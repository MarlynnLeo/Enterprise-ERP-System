const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { logger } = require('./logger');
const { FILE_TYPES } = require('../config/fileUploadPolicy');
const { FileValidator } = require('../middleware/unifiedFileUpload');
const { LOCAL_AVATAR_PREFIX } = require('./avatarUrl');

const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads');

function invalidImage(message) {
  return Object.assign(new Error(message), { code: 'PROFILE_FIELD_INVALID' });
}

function decodeBase64Image(value) {
  if (typeof value !== 'string') throw invalidImage('头像必须为图片');
  const maxSize = FILE_TYPES.AVATAR.maxSize;
  if (value.length > Math.ceil(maxSize / 3) * 4 + 100) {
    throw invalidImage(`头像大小不能超过 ${FileValidator.formatFileSize(maxSize)}`);
  }
  const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.trim());
  if (!match || !FILE_TYPES.AVATAR.mimeTypes.includes(match[1])) {
    throw invalidImage('不支持的头像图片格式');
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > maxSize)
    throw invalidImage(`头像大小不能超过 ${FileValidator.formatFileSize(maxSize)}`);
  if (
    buffer.toString('base64').replace(/=+$/, '') !== match[2].replace(/=+$/, '') ||
    !FileValidator.matchesMagic(buffer, match[1])
  ) {
    throw invalidImage('头像内容与图片格式不一致');
  }
  const extension = match[1] === 'image/jpeg' ? 'jpg' : match[1].slice('image/'.length);
  return { buffer, extension };
}

// Share MIME, size and signature rules with multipart avatar uploads.
async function saveBase64ImageToDisk(value) {
  const { buffer, extension } = decodeBase64Image(value);
  const avatarDir = path.join(UPLOADS_ROOT, 'avatars');
  await fs.mkdir(avatarDir, { recursive: true });
  const filename = `avatar_${crypto.randomUUID()}.${extension}`;
  const targetPath = path.join(avatarDir, filename);
  try {
    await fs.writeFile(targetPath, buffer, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') await fs.unlink(targetPath).catch(() => {});
    throw error;
  }
  return `${LOCAL_AVATAR_PREFIX}${filename}`;
}

// Only flat files in the public avatar directory are managed by this utility.
async function cleanupDiskImage(relativeUrl) {
  if (typeof relativeUrl !== 'string' || !relativeUrl.startsWith(LOCAL_AVATAR_PREFIX)) return false;
  const filename = relativeUrl.slice(LOCAL_AVATAR_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+\.(?:jpe?g|png|gif|webp|bmp)$/.test(filename)) return false;
  try {
    await fs.unlink(path.join(UPLOADS_ROOT, 'avatars', filename));
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn('[ImageStorage] 头像清理失败', { code: error.code });
    return false;
  }
}

module.exports = { decodeBase64Image, saveBase64ImageToDisk, cleanupDiskImage };
