/**
 * Bank Statement PDF Import — statement controller (Task 2).
 *
 * Task 2 implements ONLY the intake & file-validation portion of the parse
 * endpoint: it validates the uploaded PDF and reports the intake outcome using
 * the frozen status/errorCode contract. It does NOT perform bank detection,
 * parsing, normalization, validation, preview, or session/token creation (Task
 * 3+). On a successful intake it returns a minimal, non-sensitive acknowledgement
 * (no transaction data yet).
 *
 * HTTP mapping follows the frozen contract (project statusCode set 200/400):
 *   - ok (intake passed)       → 200
 *   - password_required        → 200 (a normal branch of the flow)
 *   - password_incorrect       → 400 INVALID_PASSWORD
 *   - unsupported_file         → 400 UNSUPPORTED_FILE
 *   - file_too_large           → 400 FILE_TOO_LARGE
 *   - unsupported_scanned      → 400 UNSUPPORTED_SCANNED
 *   - extraction_failed        → 400 EXTRACTION_FAILED
 *
 * SECURITY: the transient password is read from the request body only for the
 * duration of this handler and is never logged, persisted, or echoed.
 */

import { Response } from 'express';
import asyncHandler from '../../../shared/utils/asyncHandler';
import ResponseHandler from '../../../shared/utils/responseHandler';
import { AuthError } from '../../../shared/core/ApiError';
import { ERROR } from '../../../constant';
import { CustomRequest } from '../../../shared/middlewares/auth/authHandler';
import { statusCode } from '../../../constant';
import { validateAndInspectUpload, UploadedFile } from './pipeline/intake';

class StatementController extends ResponseHandler {
  /**
   * POST /transaction-logs/statement/parse (Task 2 portion: intake & validation).
   *
   * Multipart: `file` (PDF, provided by multer memory storage), optional
   * `password` (transient). `req.file` is typed by @types/multer.
   */
  parse = asyncHandler(async (req: CustomRequest, res: Response) => {
    if (!req.user?._id) throw new AuthError(ERROR.LOGIN_FIRST);

    const uploaded: UploadedFile | undefined = req.file
      ? {
          buffer: req.file.buffer,
          mimeType: req.file.mimetype,
          originalName: req.file.originalname,
        }
      : undefined;

    // Read the transient password from the body; never log or persist it.
    const password: string | undefined =
      typeof req.body?.password === 'string' && req.body.password.length > 0
        ? req.body.password
        : undefined;

    const result = await validateAndInspectUpload(uploaded, password);

    if (result.ok) {
      // Task 2 stops at validated bytes. Do NOT return the bytes to the client;
      // Task 3+ will consume them within the same request when implemented.
      await this.sendResponse(
        {
          status: 'intake_ok',
          file: {
            sizeBytes: result.info.sizeBytes,
            pageCount: result.info.pageCount,
            encrypted: result.info.encrypted,
          },
        },
        res
      );
      return;
    }

    // Failure outcomes → frozen status/errorCode + HTTP code.
    // password_required is a normal flow branch (HTTP 200); the rest are 400.
    const httpStatus =
      result.status === 'password_required' ? statusCode.SUCCESS : statusCode.BADREQUEST;

    res.status(httpStatus).json({
      status: result.status,
      errorCode: result.errorCode,
      message: result.message,
    });
  });
}

export { StatementController };
