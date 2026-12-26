'use strict';

// message = teks fallback (Indonesia); code + params dipakai klien untuk terjemahan (err.* di lang/*.lang)
class HttpError extends Error {
  constructor(status, message, code, params) {
    super(message);
    this.status = status;
    this.code = code || null;
    this.params = params || null;
  }
}

const ERRNO = {
  ENOENT: [404, 'tidak ditemukan', 'err.enoent'],
  EACCES: [403, 'izin ditolak', 'err.eacces'],
  EPERM: [403, 'izin ditolak', 'err.eacces'],
  EEXIST: [409, 'sudah ada', 'err.exists'],
  ENOTDIR: [400, 'bukan folder', 'err.not_dir'],
  EISDIR: [400, 'ini folder', 'err.is_dir'],
  ENOTEMPTY: [409, 'folder tidak kosong', 'err.enotempty'],
  ENOSPC: [507, 'disk penuh', 'err.enospc'],
  EROFS: [403, 'filesystem read-only', 'err.erofs']
};

function describeErr(error) {
  if (error instanceof HttpError) return { status: error.status, msg: error.message, code: error.code, params: error.params };
  if (error.type === 'entity.parse.failed') return { status: 400, msg: 'json tidak valid', code: 'err.json_invalid', params: null };
  if (error.type === 'entity.too.large') return { status: 413, msg: 'body terlalu besar', code: 'err.body_too_big', params: null };
  const known = ERRNO[error.code];
  if (known) return { status: known[0], msg: known[1], code: known[2], params: null };
  return { status: 500, msg: error.message || 'error', code: null, params: null };
}

// bentuk JSON error standar: { error, code?, params? }
function errorBody(description) {
  const body = { error: description.msg };
  if (description.code) body.code = description.code;
  if (description.params) body.params = description.params;
  return body;
}

function sendError(res, status, msg, code, params) {
  return res.status(status).json(errorBody({ msg, code, params }));
}

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { HttpError, describeErr, errorBody, sendError, wrap };
