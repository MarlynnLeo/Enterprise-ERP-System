jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/imageStorage', () => ({
  saveBase64ImageToDisk: jest.fn(),
  cleanupDiskImage: jest.fn(),
}));
const { pool } = require('../../src/config/db');
const storage = require('../../src/utils/imageStorage');
const AuthService = require('../../src/services/auth/AuthService');

let connection;
const oldAvatar = '/uploads/avatars/old.jpg';
const newAvatar = '/uploads/avatars/new.jpg';

beforeEach(() => {
  jest.clearAllMocks();
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn().mockResolvedValue([[{ avatar: oldAvatar }]]),
  };
  pool.getConnection.mockResolvedValue(connection);
  pool.execute.mockResolvedValue([[]]);
  storage.saveBase64ImageToDisk.mockResolvedValue(newAvatar);
});

test('commits replacement before deleting the prior avatar', async () => {
  await AuthService.updateAvatar(7, newAvatar);
  expect(connection.execute.mock.calls[0][0]).toContain('FOR UPDATE');
  expect(connection.execute.mock.calls[1][1]).toEqual([newAvatar, 7]);
  expect(storage.cleanupDiskImage).toHaveBeenCalledWith(oldAvatar);
  expect(connection.commit.mock.invocationCallOrder[0]).toBeLessThan(
    storage.cleanupDiskImage.mock.invocationCallOrder[0]
  );
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('database failure keeps the previous avatar and removes the new upload', async () => {
  connection.execute
    .mockResolvedValueOnce([[{ avatar: oldAvatar }]])
    .mockRejectedValueOnce(new Error('database failure'));
  await expect(AuthService.updateAvatar(7, newAvatar)).rejects.toThrow('database failure');
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(storage.cleanupDiskImage.mock.calls).toEqual([[newAvatar]]);
});

test('lost commit acknowledgement does not delete a potentially committed file', async () => {
  connection.commit.mockRejectedValueOnce(new Error('connection lost'));
  await expect(AuthService.updateAvatar(7, newAvatar)).rejects.toThrow();
  expect(storage.cleanupDiskImage).not.toHaveBeenCalled();
});

test('missing user removes the staged upload and reports failure', async () => {
  connection.execute.mockResolvedValueOnce([[]]);
  await expect(AuthService.updateAvatar(7, newAvatar)).rejects.toMatchObject({
    code: 'PROFILE_USER_NOT_FOUND',
  });
  expect(storage.cleanupDiskImage).toHaveBeenCalledWith(newAvatar);
});

test('base64 profile replacement persists the disk path and clears old storage', async () => {
  await AuthService.updateUserProfile(7, { avatar: 'data:image/png;base64,test', bio: 'About me' });
  expect(storage.saveBase64ImageToDisk).toHaveBeenCalledWith('data:image/png;base64,test');
  expect(connection.execute.mock.calls[1][1]).toEqual(['About me', newAvatar, 7]);
});

test('invalid base64 is an error even when other profile fields are present', async () => {
  storage.saveBase64ImageToDisk.mockRejectedValueOnce(
    Object.assign(new Error('invalid image'), { code: 'PROFILE_FIELD_INVALID' })
  );
  await expect(
    AuthService.updateUserProfile(7, { avatar: 'data:invalid', bio: 'About me' })
  ).rejects.toMatchObject({ code: 'PROFILE_FIELD_INVALID' });
  expect(connection.execute).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('direct references cannot adopt another users file or escape the avatar directory', async () => {
  await expect(
    AuthService.updateUserProfile(7, { avatar: '/uploads/avatars/../document.pdf' })
  ).rejects.toMatchObject({ code: 'PROFILE_FIELD_INVALID' });
  expect(storage.cleanupDiskImage).not.toHaveBeenCalled();
});

test('clearing an avatar preserves a file still referenced by another user', async () => {
  pool.execute.mockResolvedValueOnce([[{ id: 8 }]]);
  await AuthService.updateUserProfile(7, { avatar: null });
  expect(connection.execute.mock.calls[1][1]).toEqual([null, 7]);
  expect(storage.cleanupDiskImage).not.toHaveBeenCalled();
});

test('post-commit cleanup failure does not turn a successful save into an error', async () => {
  pool.execute.mockRejectedValueOnce(new Error('cleanup lookup failed'));
  await expect(AuthService.updateAvatar(7, newAvatar)).resolves.toBe(true);
});
