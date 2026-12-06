/**
 * Multer File Upload Configuration
 */

const multer = require('multer');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('path');
const config = require('../../../config');

// Use memory storage so we can safely sanitize, inspect, and save via fileStorage
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (config.uploads.allowedExtensions.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error(`File type ${ext} is not supported. Allowed formats: ${config.uploads.allowedExtensions.join(', ')}`));
  }
};

const upload = multer({
  storage,
  limits: {
    fileSize: config.uploads.maxSizeBytes
  },
  fileFilter
});

// Multipart stream callbacks can run in the HTTP request's original async
// context, outside the cloud transaction created by the database middleware.
function preserveContext(parse) {
  return (req, res, next) => parse(req, res, AsyncLocalStorage.bind(next));
}

module.exports = {
  single: (name) => preserveContext(upload.single(name)),
  array: (name, maxCount) => preserveContext(upload.array(name, maxCount)),
  fields: (fields) => preserveContext(upload.fields(fields))
};
