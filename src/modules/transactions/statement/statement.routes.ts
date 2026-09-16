/**
 * Bank Statement PDF Import — statement routes (Task 2).
 *
 * Wires the multipart PDF upload into the intake/validation handler.
 *
 * Upload handling:
 *   - multer with MEMORY storage → in-memory Buffer (no /tmp, Lambda-safe).
 *   - a hard byte limit is enforced at the multer layer so oversized uploads are
 *     rejected before reaching the handler; the intake layer also re-checks size.
 *   - single file field named `file`.
 */

import express, { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import authHandler from '../../../shared/middlewares/auth/authHandler';
import { statusCode } from '../../../constant';
import { DEFAULT_MAX_SIZE_BYTES } from './pipeline/intake';
import { StatementController } from './statement.controller';

const statementRoute = express.Router();
const statementController = new StatementController();

// Memory storage keeps the file as an in-memory Buffer (never written to disk).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: DEFAULT_MAX_SIZE_BYTES, files: 1 },
});

/**
 * Wrap multer so its errors (e.g. LIMIT_FILE_SIZE) are converted into the frozen
 * status/errorCode contract instead of leaking a generic 500.
 */
function uploadSinglePdf(req: Request, res: Response, next: NextFunction): void {
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(statusCode.BADREQUEST).json({
        status: 'file_too_large',
        errorCode: 'FILE_TOO_LARGE',
        message: `File exceeds the maximum allowed size of ${DEFAULT_MAX_SIZE_BYTES} bytes.`,
      });
      return;
    }
    // Any other multipart error → unsupported/invalid upload (no internals leaked).
    res.status(statusCode.BADREQUEST).json({
      status: 'unsupported_file',
      errorCode: 'UNSUPPORTED_FILE',
      message: 'Invalid file upload.',
    });
  });
}

/**
 * @openapi
 * /api/v1/transactions/statement/parse:
 *   post:
 *     tags:
 *       - Transactions
 *     summary: Upload a bank statement PDF (intake & validation)
 *     description: >-
 *       Validates an uploaded bank statement PDF (type, size, PDF signature,
 *       encryption, scanned detection). Task 2 covers intake only; bank
 *       detection, parsing, preview, and confirmation are added in later tasks.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Intake succeeded, or a password is required.
 *       400:
 *         description: Unsupported/too-large/incorrect-password/scanned/malformed PDF.
 */
statementRoute.post('/parse', authHandler.userAccess, uploadSinglePdf, statementController.parse);

export { statementRoute };
