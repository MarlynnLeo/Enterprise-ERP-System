/**
 * 统一文件上传中间件
 * 提供标准化的文件上传、验证和处理功能
 */

const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const crypto = require('crypto');
const { ErrorFactory } = require('./unifiedErrorHandler');
const { FILE_TYPES, ATTACHMENT_MAX_SIZE, EXCEL_EXTENSIONS } = require('../config/fileUploadPolicy');
const {
  SQL_FIELD_MODES,
  containsSQLInjection,
  getSQLFieldMode,
  isOpaqueAIField,
} = require('./inputSecurityPolicy');
const { sanitizeObject, MAX_INPUT_DEPTH } = require('./inputValidation');
const { XSS_PATTERNS } = require('./securityEnhanced');

// 存储策略
const STORAGE_STRATEGIES = {
  DISK: 'disk',
  MEMORY: 'memory',
  CLOUD: 'cloud',
};

// 文件上传配置类
class FileUploadConfig {
  constructor(options = {}) {
    this.allowedTypes = options.allowedTypes || ['DOCUMENT'];
    this.maxSize = options.maxSize || 10 * 1024 * 1024;
    this.storage = options.storage || STORAGE_STRATEGIES.DISK;
    this.destination = options.destination || 'uploads';
    this.preserveOriginalName = options.preserveOriginalName || false;
    this.generateThumbnails = options.generateThumbnails || false;
    this.allowMultiple = options.allowMultiple || false;
    this.maxFiles = options.maxFiles || 5;
    this.fieldName = options.fieldName || (this.allowMultiple ? 'files' : 'file');
    this.urlPrefix =
      options.urlPrefix || `/${this.destination.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}`;
  }

  getAllowedExtensions() {
    const extensions = new Set();
    this.allowedTypes.forEach((type) => {
      if (FILE_TYPES[type]) {
        FILE_TYPES[type].extensions.forEach((ext) => extensions.add(ext));
      }
    });
    return Array.from(extensions);
  }

  getAllowedMimeTypes() {
    const mimeTypes = new Set();
    this.allowedTypes.forEach((type) => {
      if (FILE_TYPES[type]) {
        FILE_TYPES[type].mimeTypes.forEach((mime) => mimeTypes.add(mime));
      }
    });
    return Array.from(mimeTypes);
  }

  getMaxFileSize() {
    return Math.min(
      this.maxSize,
      Math.max(
        ...this.allowedTypes.map((type) =>
          FILE_TYPES[type] ? FILE_TYPES[type].maxSize : this.maxSize
        )
      )
    );
  }
}

// Magic bytes — 防止仅靠 MIME/扩展名伪造上传
const MAGIC_SIGNATURES = {
  'image/jpeg': [[0xff, 0xd8, 0xff]],
  'image/png': [[0x89, 0x50, 0x4e, 0x47]],
  'image/gif': [
    [0x47, 0x49, 0x46, 0x38, 0x37, 0x61],
    [0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
  ],
  'image/webp': null, // special RIFF+WEBP
  'image/bmp': [[0x42, 0x4d]],
  'application/pdf': [[0x25, 0x50, 0x44, 0x46]], // %PDF
  'application/zip': [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
  ],
  'application/x-rar-compressed': [[0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]],
  'application/vnd.rar': [[0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]],
  'application/x-7z-compressed': [[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
  ],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
  ],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
  ],
  'application/msword': [[0xd0, 0xcf, 0x11, 0xe0]],
  'application/vnd.ms-excel': [[0xd0, 0xcf, 0x11, 0xe0]],
  'application/vnd.ms-powerpoint': [[0xd0, 0xcf, 0x11, 0xe0]],
  'text/plain': null, // skip binary magic unless extension implies binary format
  'text/csv': null,
  'application/octet-stream': null,
};

const BINARY_EXTENSION_MIME_MAP = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.rar': 'application/vnd.rar',
  '.7z': 'application/x-7z-compressed',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
});

// 文件验证器
class FileValidator {
  static matchesMagic(buffer, mimetype) {
    if (!buffer || buffer.length < 4) return false;
    if (mimetype === 'image/webp') {
      return (
        buffer.subarray(0, 4).equals(Buffer.from('RIFF')) &&
        buffer.length >= 12 &&
        buffer.subarray(8, 12).equals(Buffer.from('WEBP'))
      );
    }
    const sigs = MAGIC_SIGNATURES[mimetype];
    if (sigs === null) return true; // 文本等跳过
    if (!sigs) {
      // 未知 MIME：若扩展名是图片/pdf 则拒绝；其它放行扩展名校验结果
      return true;
    }
    return sigs.some((sig) => {
      if (buffer.length < sig.length) return false;
      for (let i = 0; i < sig.length; i++) {
        if (buffer[i] !== sig[i]) return false;
      }
      return true;
    });
  }

  static async readFileHead(file, length = 16) {
    if (file.buffer && Buffer.isBuffer(file.buffer)) {
      return file.buffer.subarray(0, Math.min(length, file.buffer.length));
    }
    if (file.path) {
      const fsSync = require('fs');
      const fd = fsSync.openSync(file.path, 'r');
      try {
        const buf = Buffer.alloc(length);
        const n = fsSync.readSync(fd, buf, 0, length, 0);
        return buf.subarray(0, n);
      } finally {
        fsSync.closeSync(fd);
      }
    }
    return null;
  }

  static validateFile(file, config) {
    const errors = [];

    if (file.size > config.getMaxFileSize()) {
      errors.push(`文件大小不能超过 ${this.formatFileSize(config.getMaxFileSize())}`);
    }

    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExtensions = config.getAllowedExtensions();
    if (!allowedExtensions.includes(ext)) {
      errors.push(`不支持的文件类型，允许的类型: ${allowedExtensions.join(', ')}`);
    }

    const allowedMimeTypes = config.getAllowedMimeTypes();
    if (!allowedMimeTypes.includes(file.mimetype)) {
      errors.push('不支持的文件格式');
    }

    // Some clients report legacy Excel files as octet-stream.  Never allow
    // that generic MIME to broaden the contract to arbitrary extensions; the
    // async post-upload validator performs the signature/text check.
    if (file.mimetype === 'application/octet-stream' && !EXCEL_EXTENSIONS.includes(ext)) {
      errors.push('application/octet-stream 仅允许 Excel/CSV 扩展名');
    }

    if (this.hasUnsafeCharacters(file.originalname)) {
      errors.push('文件名包含不安全的字符');
    }

    return {
      isValid: errors.length === 0,
      errors,
    };
  }

  /** 落盘后校验 magic bytes；失败应删除文件 */
  static async validateMagicAfterUpload(file) {
    if (!file) return { isValid: true, errors: [] };

    if (file.mimetype === 'application/octet-stream') {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!EXCEL_EXTENSIONS.includes(ext)) {
        return {
          isValid: false,
          errors: ['application/octet-stream 仅允许 .xls、.xlsx 或 .csv 文件'],
        };
      }

      try {
        const head = await this.readFileHead(file, 4096);
        if (!head || head.length === 0) {
          return { isValid: false, errors: ['无法读取 Excel/CSV 文件内容'] };
        }

        if (ext === '.xls') {
          const valid = MAGIC_SIGNATURES['application/vnd.ms-excel'].some((sig) =>
            sig.every((byte, index) => head[index] === byte)
          );
          return valid
            ? { isValid: true, errors: [] }
            : { isValid: false, errors: ['文件内容与 .xls 扩展名不符'] };
        }

        if (ext === '.xlsx') {
          const valid = [
            [0x50, 0x4b, 0x03, 0x04],
            [0x50, 0x4b, 0x05, 0x06],
          ].some((sig) => sig.every((byte, index) => head[index] === byte));
          return valid
            ? { isValid: true, errors: [] }
            : { isValid: false, errors: ['文件内容与 .xlsx 扩展名不符'] };
        }

        // CSV has no fixed magic bytes.  Reject binary payloads and invalid
        // UTF-8 while accepting comma/semicolon/tab-delimited or plain text.
        if (head.includes(0)) {
          return { isValid: false, errors: ['CSV 文件不能包含二进制内容'] };
        }
        const text = head.toString('utf8');
        if (text.includes('\uFFFD')) {
          return { isValid: false, errors: ['CSV 文件编码无效'] };
        }
        return { isValid: true, errors: [] };
      } catch {
        return { isValid: false, errors: ['无法读取文件内容进行安全校验'] };
      }
    }

    const mime = file.mimetype;
    const sig = MAGIC_SIGNATURES[mime];
    const ext = path.extname(file.originalname || '').toLowerCase();
    const expectedByExt = BINARY_EXTENSION_MIME_MAP[ext];

    if ((sig === null || sig === undefined) && !expectedByExt) {
      return { isValid: true, errors: [] };
    }

    try {
      const head = await this.readFileHead(file, 16);
      if (!head || head.length === 0) {
        return { isValid: false, errors: ['文件内容为空或无法读取（magic bytes 校验失败）'] };
      }

      if (sig && !this.matchesMagic(head, mime)) {
        return {
          isValid: false,
          errors: ['文件内容与声明类型不符（magic bytes 校验失败）'],
        };
      }

      // 强制交叉核对二进制扩展名真实文件头，阻断 Content-Type: text/plain 等伪装绕过
      if (
        expectedByExt &&
        (expectedByExt === 'image/webp' || MAGIC_SIGNATURES[expectedByExt]) &&
        !this.matchesMagic(head, expectedByExt)
      ) {
        return {
          isValid: false,
          errors: ['文件内容与扩展名不符（magic bytes 校验失败）'],
        };
      }
      return { isValid: true, errors: [] };
    } catch {
      return { isValid: false, errors: ['无法读取文件内容进行安全校验'] };
    }
  }

  static hasUnsafeCharacters(filename) {
    // 检查危险字符和路径遍历
    // eslint-disable-next-line no-control-regex -- filenames must reject ASCII control characters.
    const unsafePattern = new RegExp('[<>:"|?*\\x00-\\x1f]|\\.\\.|/|\\\\');
    return unsafePattern.test(filename);
  }

  static formatFileSize(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }
}

// 文件名生成器
class FilenameGenerator {
  static generate(originalname, preserveOriginal = false) {
    const ext = path.extname(originalname).toLowerCase();
    const basename = path.basename(originalname, ext);
    const random = crypto.randomBytes(16).toString('hex');

    if (preserveOriginal) {
      // 清理原始文件名并附带 128-bit 随机熵防止路径枚举
      const cleanBasename = basename.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_').substring(0, 50);
      return `${cleanBasename}_${Date.now()}_${random}${ext}`;
    } else {
      // 生成不可预测的唯一文件名（16字节 = 128-bit 熵）
      const timestamp = Date.now();
      return `file_${timestamp}_${random}${ext}`;
    }
  }
}

async function cleanupUploadedTempFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return;
  await Promise.all(
    files.map(async (item) => {
      if (item?.path) {
        try {
          await fs.unlink(item.path);
        } catch {
          /* ignore */
        }
      }
    })
  );
}

function validateAndSanitizeParsedMultipartBody(req) {
  if (
    process.env.ENABLE_INPUT_SANITIZATION === 'false' ||
    !req.body ||
    typeof req.body !== 'object'
  ) {
    return;
  }
  const keys = Object.keys(req.body);
  if (keys.length === 0) return;

  const requestPath = (req.originalUrl || req.path || '').split('?')[0];
  const checkField = (value, fieldPath, depth) => {
    if (depth > MAX_INPUT_DEPTH) {
      throw ErrorFactory.validation('输入数据嵌套层级超过限制');
    }
    if (typeof value === 'string') {
      const sqlMode = getSQLFieldMode(requestPath, fieldPath);
      if (sqlMode !== SQL_FIELD_MODES.SKIP && containsSQLInjection(value, sqlMode)) {
        throw ErrorFactory.validation('检测到非法表单输入');
      }
      if (!isOpaqueAIField(requestPath, fieldPath)) {
        for (const pattern of XSS_PATTERNS) {
          if (pattern.test(value)) {
            throw ErrorFactory.validation('检测到不安全的脚本输入');
          }
        }
      }
    } else if (value !== null && typeof value === 'object') {
      for (const key of Object.keys(value)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        checkField(value[key], `${fieldPath}.${key}`, depth + 1);
      }
    }
  };

  checkField(req.body, 'body', 0);
  req.body = sanitizeObject(req.body, 0, MAX_INPUT_DEPTH, 'body', requestPath);
}

// 存储策略工厂
class StorageFactory {
  static createDiskStorage(config) {
    return multer.diskStorage({
      destination: async (req, file, cb) => {
        try {
          const uploadPath = path.join(process.cwd(), config.destination);
          await fs.mkdir(uploadPath, { recursive: true });
          cb(null, uploadPath);
        } catch (error) {
          cb(error);
        }
      },
      filename: (req, file, cb) => {
        const filename = FilenameGenerator.generate(file.originalname, config.preserveOriginalName);
        cb(null, filename);
      },
    });
  }

  static createMemoryStorage() {
    return multer.memoryStorage();
  }
}

// 统一文件上传中间件工厂
function createFileUploadMiddleware(options = {}) {
  const config = new FileUploadConfig(options);

  // 选择存储策略
  let storage;
  switch (config.storage) {
    case STORAGE_STRATEGIES.MEMORY:
      storage = StorageFactory.createMemoryStorage();
      break;
    case STORAGE_STRATEGIES.DISK:
    default:
      storage = StorageFactory.createDiskStorage(config);
      break;
  }

  // 创建multer实例
  const upload = multer({
    storage,
    limits: {
      fileSize: config.getMaxFileSize(),
      files: config.maxFiles,
    },
    fileFilter: (req, file, cb) => {
      const validation = FileValidator.validateFile(file, config);
      if (validation.isValid) {
        cb(null, true);
      } else {
        cb(new Error(validation.errors.join('; ')));
      }
    },
  });

  // 返回中间件函数
  return (req, res, next) => {
    const uploadHandler = config.allowMultiple
      ? upload.array(config.fieldName, config.maxFiles)
      : upload.single(config.fieldName);

    uploadHandler(req, res, async (err) => {
      if (err) {
        let error;

        if (err.code === 'LIMIT_FILE_SIZE') {
          error = ErrorFactory.business(
            'FILE_TOO_LARGE',
            `文件大小不能超过 ${FileValidator.formatFileSize(config.getMaxFileSize())}`
          );
        } else if (err.code === 'LIMIT_FILE_COUNT') {
          error = ErrorFactory.business(
            'VALIDATION_ERROR',
            `最多只能上传 ${config.maxFiles} 个文件`
          );
        } else if (
          err.message.includes('不支持的文件类型') ||
          err.message.includes('不支持的文件格式')
        ) {
          error = ErrorFactory.business('INVALID_FILE_TYPE', err.message);
        } else {
          error = ErrorFactory.business('FILE_UPLOAD_ERROR', err.message || '文件上传失败');
        }

        return next(error);
      }

      const uploaded = req.files?.length
        ? Array.isArray(req.files)
          ? req.files
          : Object.values(req.files).flat()
        : req.file
          ? [req.file]
          : [];

      try {
        for (const file of uploaded) {
          const magic = await FileValidator.validateMagicAfterUpload(file);
          if (!magic.isValid) {
            await cleanupUploadedTempFiles(uploaded);
            return next(
              ErrorFactory.business(
                'INVALID_FILE_TYPE',
                magic.errors.join('; ') || '文件内容安全校验失败'
              )
            );
          }
        }

        validateAndSanitizeParsedMultipartBody(req);
      } catch (validationError) {
        await cleanupUploadedTempFiles(uploaded);
        if (validationError?.name === 'UnifiedAppError') {
          return next(validationError);
        }
        return next(
          ErrorFactory.business('FILE_UPLOAD_ERROR', validationError.message || '文件安全校验失败')
        );
      }

      // 添加文件信息到请求对象
      if (req.file) {
        req.fileInfo = {
          originalName: req.file.originalname,
          filename: req.file.filename,
          size: req.file.size,
          mimetype: req.file.mimetype,
          path: req.file.path,
          url:
            config.storage === STORAGE_STRATEGIES.DISK
              ? `${config.urlPrefix}/${req.file.filename}`
              : null,
        };
      }

      if (req.files) {
        req.filesInfo = req.files.map((file) => ({
          originalName: file.originalname,
          filename: file.filename,
          size: file.size,
          mimetype: file.mimetype,
          path: file.path,
          url:
            config.storage === STORAGE_STRATEGIES.DISK
              ? `${config.urlPrefix}/${file.filename}`
              : null,
        }));
      }

      next();
    });
  };
}

// 预定义的文件上传中间件
const FileUploadMiddlewares = {
  // 图片上传
  image: createFileUploadMiddleware({
    allowedTypes: ['IMAGE'],
    maxSize: 5 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/images',
  }),

  // 文档上传
  document: createFileUploadMiddleware({
    allowedTypes: ['DOCUMENT'],
    maxSize: 10 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/documents',
  }),

  // Excel文件上传
  excel: createFileUploadMiddleware({
    allowedTypes: ['EXCEL'],
    maxSize: 10 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.MEMORY, // Excel通常需要立即处理
  }),

  // 多文件上传
  multiple: createFileUploadMiddleware({
    allowedTypes: ['IMAGE', 'DOCUMENT'],
    allowMultiple: true,
    maxFiles: 5,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/multiple',
  }),

  // ERP通用附件上传
  attachment: createFileUploadMiddleware({
    allowedTypes: ['IMAGE', 'DOCUMENT', 'EXCEL', 'ARCHIVE'],
    maxSize: 50 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads',
  }),

  // 通用附件单文件上传
  attachmentFile: createFileUploadMiddleware({
    allowedTypes: ['IMAGE', 'DOCUMENT', 'EXCEL', 'ARCHIVE'],
    maxSize: ATTACHMENT_MAX_SIZE,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/attachments',
    fieldName: 'file',
  }),

  // 通用附件多文件上传
  attachmentFiles: createFileUploadMiddleware({
    allowedTypes: ['IMAGE', 'DOCUMENT', 'EXCEL', 'ARCHIVE'],
    maxSize: ATTACHMENT_MAX_SIZE,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/attachments',
    fieldName: 'files',
    allowMultiple: true,
    maxFiles: 5,
  }),

  // 用户头像上传
  avatar: createFileUploadMiddleware({
    allowedTypes: ['AVATAR'],
    maxSize: FILE_TYPES.AVATAR.maxSize,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/avatars',
    fieldName: 'avatar',
  }),

  // 打印Logo上传
  logo: createFileUploadMiddleware({
    allowedTypes: ['IMAGE'],
    maxSize: 5 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.DISK,
    destination: 'uploads/logos',
    fieldName: 'logo',
  }),

  // 质量检验模板 Word (.docx) 上传（内存存储解析）
  docxTemplate: createFileUploadMiddleware({
    allowedTypes: ['DOCUMENT'],
    maxSize: 10 * 1024 * 1024,
    storage: STORAGE_STRATEGIES.MEMORY,
    fieldName: 'file',
  }),
};

module.exports = {
  ATTACHMENT_MAX_SIZE,
  FILE_TYPES,
  STORAGE_STRATEGIES,
  FileUploadConfig,
  FileValidator,
  FilenameGenerator,
  createFileUploadMiddleware,
  FileUploadMiddlewares,
};
