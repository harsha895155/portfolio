/**
 * Document Controller
 */

const fs = require('fs');
const pdfParse = require('pdf-parse');
const { suggestProofFields } = require('../processors/portfolioProofFields');
const path = require('path');
const db = require('../../../infrastructure/database/db');
const cloudDocuments = require('../../../infrastructure/storage/cloudDocuments');
const authService = require('../../authentication/services/authService');
const config = require('../../../../config');
const documentService = require('../services/documentService');
const fileStorage = require('../../../infrastructure/storage/fileStorage');
const responseHelper = require('../../../shared/utils/responseHelper');
const logger = require('../../../shared/utils/logger');

function getMimeTypeFromExt(ext) {
  const e = (ext || '').toLowerCase();
  switch (e) {
    case '.pdf': return 'application/pdf';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.webp': return 'image/webp';
    case '.gif': return 'image/gif';
    case '.svg': return 'image/svg+xml';
    case '.txt': return 'text/plain';
    case '.doc': return 'application/msword';
    case '.docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default: return 'application/octet-stream';
  }
}

function resolveFile(id) {
  if (!id) return null;
  const cleanId = decodeURIComponent(String(id).trim()).replace(/^(\.?\/)+/, '');
  const safeBase = path.basename(cleanId);
  const ext = path.extname(safeBase);

  // Search directories priority list
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const searchDirs = [
    ...(isServerless ? ['/tmp/storage/media', '/tmp/storage/private_documents'] : []),
    path.resolve(config.paths.root, 'media'),
    path.resolve(config.paths.root, 'storage/media'),
    config.paths.storageDir,
    config.paths.root
  ];

  // 1. Check Document Service / DB record
  const doc = documentService.getDocument(cleanId) || documentService.getDocument(safeBase);
  if (doc) {
    if (doc.diskFilename) {
      const filePath = fileStorage.getFilePath(doc.diskFilename);
      if (filePath && fs.existsSync(filePath)) {
        return {
          filePath,
          originalName: doc.originalName || doc.diskFilename,
          mimeType: doc.mimeType || getMimeTypeFromExt(doc.ext || path.extname(doc.diskFilename))
        };
      }
    }
    // If diskFilename wasn't found directly, try finding doc.originalName
    if (doc.originalName) {
      for (const dir of searchDirs) {
        if (!fs.existsSync(dir)) continue;
        const cand = path.join(dir, doc.originalName);
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return {
            filePath: cand,
            originalName: doc.originalName,
            mimeType: doc.mimeType || getMimeTypeFromExt(path.extname(doc.originalName))
          };
        }
      }
    }
  }

  // 2. Direct search across searchDirs for safeBase
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    const cand = path.join(dir, safeBase);
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return {
        filePath: cand,
        originalName: safeBase,
        mimeType: getMimeTypeFromExt(ext)
      };
    }
  }

  // 3. Case-insensitive / normalized search across searchDirs
  const lowerBase = safeBase.toLowerCase();
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      const files = fs.readdirSync(dir);
      const match = files.find(f => f.toLowerCase() === lowerBase || (doc && doc.diskFilename && f.toLowerCase() === doc.diskFilename.toLowerCase()) || (doc && doc.originalName && f.toLowerCase() === doc.originalName.toLowerCase()));
      if (match) {
        const matchPath = path.join(dir, match);
        if (fs.statSync(matchPath).isFile()) {
          return {
            filePath: matchPath,
            originalName: doc?.originalName || match,
            mimeType: doc?.mimeType || getMimeTypeFromExt(path.extname(match))
          };
        }
      }
    } catch (e) {}
  }

  return null;
}

function canViewCloudDocument(req, doc) {
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
  const token = bearer || req.cookies?.admin_token || req.query.token;
  if (typeof token === 'string' && authService.verifyToken(token)) return true;

  // Uploading or saving a draft does not publish the file. Only public
  // portfolio entries with an explicit published proof link can expose it.
  const published = db.get('published') || {};
  const links = ['achievements', 'projects', 'certifications'].flatMap(section =>
    Array.isArray(published[section]) ? published[section] : []
  );
  const proofUrl = '/api/documents/' + encodeURIComponent(doc.id) + '/view';
  return links.some(item => item?.certFile === proofUrl);
}

async function serveDocument(req, res, disposition) {
  try {
    const doc = documentService.getDocument(req.params.id);
    if (doc?.storageKey) {
      if (!canViewCloudDocument(req, doc)) return responseHelper.notFound(res, 'Proof document is not published');
      const bytes = await cloudDocuments.download(doc.storageKey);
      res.setHeader('Content-Type', getMimeTypeFromExt(doc.ext));
      res.setHeader('Content-Disposition', disposition + '; filename="' + encodeURIComponent(doc.originalName) + '"');
      return res.send(bytes);
    }
    const resolved = resolveFile(req.params.id);
    if (!resolved) return responseHelper.notFound(res, 'Document file not found on disk');
    res.setHeader('Content-Disposition', disposition + '; filename="' + encodeURIComponent(resolved.originalName) + '"');
    res.setHeader('Content-Type', resolved.mimeType);
    return res.sendFile(resolved.filePath);
  } catch (err) {
    logger.error('Could not serve document', err);
    return responseHelper.error(res, 'Could not retrieve the proof document. Please retry.', 503);
  }
}

const documentController = {
  suggestFields: async (req, res) => {
    const buffer = req.file?.buffer;
    if (!buffer || buffer.subarray(0, 5).toString() !== '%PDF-') {
      return responseHelper.badRequest(res, 'Choose a readable PDF file.');
    }
    try {
      const pdf = await pdfParse(Uint8Array.from(buffer), { max: 10 });
      return responseHelper.success(res, suggestProofFields(pdf.text, 'certification'), 'PDF suggestions ready');
    } catch (_) {
      return responseHelper.badRequest(res, 'Could not read this PDF. Enter the date and description manually.');
    }
  },

  upload: async (req, res) => {
    try {
      if (!req.file) {
        return responseHelper.badRequest(res, 'No file was uploaded');
      }

      const category = req.body.category || 'Auto-Detect';
      const result = await documentService.processUpload(req.file, category);

      return responseHelper.success(res, result, 'Document uploaded and analyzed successfully', 201);
    } catch (err) {
      logger.error('Document upload failure', err);
      return responseHelper.error(res, err.message || 'File upload error', err.status || 500);
    }
  },

  list: (req, res) => {
    try {
      const docs = documentService.getAllDocuments();
      return responseHelper.success(res, docs, 'Documents retrieved');
    } catch (err) {
      logger.error('Failed to list documents', err);
      return responseHelper.error(res, 'Could not retrieve documents');
    }
  },

  getById: (req, res) => {
    const doc = documentService.getDocument(req.params.id);
    if (!doc) {
      return responseHelper.notFound(res, 'Document not found');
    }
    return responseHelper.success(res, doc, 'Document found');
  },

  view: (req, res) => serveDocument(req, res, 'inline'),

  download: (req, res) => serveDocument(req, res, 'attachment'),

  delete: async (req, res) => {
    try {
      const success = await documentService.deleteDocument(req.params.id);
      if (!success) {
        return responseHelper.notFound(res, 'Document not found or could not be removed');
      }
      return responseHelper.success(res, null, 'Document removed successfully');
    } catch (err) {
      logger.error('Error removing document', err);
      return responseHelper.badRequest(res, err.message);
    }
  },

  batchDelete: async (req, res) => {
    try {
      const { ids } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return responseHelper.badRequest(res, 'Array of document ids is required');
      }
      const result = await documentService.batchDeleteDocuments(ids);
      return responseHelper.success(res, result, `Successfully removed ${result.count} document(s)`);
    } catch (err) {
      logger.error('Error batch removing documents', err);
      return responseHelper.badRequest(res, err.message);
    }
  }
};

module.exports = documentController;
