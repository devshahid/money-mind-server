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
 *     summary: Parse a bank statement PDF into a reviewable preview (stateless)
 *     description: >-
 *       Validates, extracts, detects the bank, parses, normalizes, and validates
 *       an uploaded bank statement PDF, returning a preview of transactions for
 *       the user to review. Stores nothing server-side (stateless); the client
 *       re-sends the chosen rows to /confirm. Optional `password` is used only
 *       when the PDF is encrypted. Optional `bankHint` breaks a detection tie.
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
 *               bankHint:
 *                 type: string
 *     responses:
 *       200:
 *         description: preview_ready, or password_required (a normal flow branch).
 *       400:
 *         description: >-
 *           unsupported_file / file_too_large / password_incorrect /
 *           unsupported_scanned / unsupported_bank / ambiguous_bank /
 *           extraction_failed / parse_failed / validation_failed.
 */
statementRoute.post('/parse', authHandler.userAccess, uploadSinglePdf, statementController.parse);

/**
 * @openapi
 * /api/v1/transactions/statement/confirm:
 *   post:
 *     tags:
 *       - Transactions
 *     summary: Confirm and import the reviewed statement transactions
 *     description: >-
 *       Persists the user-selected transactions via the existing transaction
 *       pipeline. Idempotent/retry-safe via per-user duplicate detection
 *       (duplicates are skipped, not re-inserted).
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - bankName
 *               - transactions
 *             properties:
 *               bankName:
 *                 type: string
 *               transactions:
 *                 type: array
 *                 items:
 *                   type: object
 *     responses:
 *       200:
 *         description: '{ inserted, skipped, uploadKey }'
 */
statementRoute.post('/confirm', authHandler.userAccess, statementController.confirm);

export { statementRoute };
