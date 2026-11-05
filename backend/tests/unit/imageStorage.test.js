jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return { ...actual, promises: { mkdir: jest.fn(), writeFile: jest.fn(), unlink: jest.fn() } };
});
const fs = require('fs').promises;
const { FILE_TYPES } = require('../../src/config/fileUploadPolicy');
const {
  decodeBase64Image,
  saveBase64ImageToDisk,
  cleanupDiskImage,
} = require('../../src/utils/imageStorage');
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const dataUrl = (mime, buffer) => `data:${mime};base64,${buffer.toString('base64')}`;

beforeEach(() => jest.clearAllMocks());

test('stores validated image content once using a unique relative URL', async () => {
  const url = await saveBase64ImageToDisk(dataUrl('image/png', png));
  expect(url).toMatch(/^\/uploads\/avatars\/avatar_[\da-f-]+\.png$/);
  expect(fs.writeFile).toHaveBeenCalledWith(expect.any(String), png, { flag: 'wx' });
});

test.each([
  ['image/webp', Buffer.from('not a WebP image')],
  ['image/webp', Buffer.from('RIFF0000WAVE')],
  ['image/png', Buffer.from('not a PNG image')],
  ['image/gif', Buffer.from('GIFbad')],
  ['image/svg', Buffer.from('<svg></svg>')],
])('rejects an invalid %s payload', (mime, buffer) => {
  expect(() => decodeBase64Image(dataUrl(mime, buffer))).toThrow();
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('accepts the full WebP RIFF/WEBP signature', () => {
  expect(decodeBase64Image(dataUrl('image/webp', Buffer.from('RIFF0000WEBP'))).extension).toBe(
    'webp'
  );
});

test('rejects data larger than the multipart avatar size limit before writing', async () => {
  const buffer = Buffer.alloc(FILE_TYPES.AVATAR.maxSize + 1);
  png.copy(buffer);
  await expect(saveBase64ImageToDisk(dataUrl('image/png', buffer))).rejects.toMatchObject({
    code: 'PROFILE_FIELD_INVALID',
  });
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test.each([
  '/uploads/avatars/../secret.png',
  '/uploads/avatars/..%2fsecret.png',
  '/uploads/documents/file.png',
  '/uploads/avatars/sub/file.png',
])('cannot delete outside the flat avatar directory: %s', async (url) => {
  await expect(cleanupDiskImage(url)).resolves.toBe(false);
  expect(fs.unlink).not.toHaveBeenCalled();
});
