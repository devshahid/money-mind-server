/**
 * Bank Statement PDF Import — statement controller (Task 9).
 *
 * Two stateless endpoints under /transaction-logs/statement:
 *   - POST /parse   (multipart: file + optional password + optional bankHint)
 *   - POST /confirm ({ bankName, transactions })
 *
 * HTTP mapping (frozen contract, project statusCode set 200/400/401/500):
 *   - preview_ready / confirm ok → 200
 *   - password_required          → 200 (a normal branch of the flow)
 *   - every other parse status   → 400 with its errorCode
 *   - unauthenticated            → 401 (AuthError)
 *
 * SECURITY: the transient password is read from the multipart body only for the
 * duration of the parse handler and is never logged (redacted by the app's
 * SENSITIVE_BODY_FIELDS), persisted, or echoed.
 */

import { Response } from 'express';
import asyncHandler from '../../../shared/utils/asyncHandler';
import ResponseHandler from '../../../shared/utils/responseHandler';
import { AuthError, ClientError } from '../../../shared/core/ApiError';
import { ERROR, statusCode } from '../../../constant';
import { CustomRequest } from '../../../shared/middlewares/auth/authHandler';
import { StatementIngestionService } from './statement.service';
import type { BankId } from '../banks/types';
import type { CanonicalTransaction } from './types/canonical-transaction';

class StatementController extends ResponseHandler {
  /**
   * POST /transaction-logs/statement/parse — stateless parse → preview.
   */
  parse = asyncHandler(async (req: CustomRequest, res: Response) => {
    if (!req.user?._id) throw new AuthError(ERROR.LOGIN_FIRST);

    const file = req.file
      ? {
          buffer: req.file.buffer,
          mimeType: req.file.mimetype,
          originalName: req.file.originalname,
        }
      : undefined;

    // Transient password from the multipart body; never logged or persisted.
    const password: string | undefined =
      typeof req.body?.password === 'string' && req.body.password.length > 0
        ? req.body.password
        : undefined;

    const bankHint: BankId | undefined =
      typeof req.body?.bankHint === 'string' ? (req.body.bankHint as BankId) : undefined;

    const service = new StatementIngestionService(req.user._id);
    const result = await service.parseStatement(file, password, { bankHint });

    // password_required is a normal 200 flow-branch; every other non-success
    // parse status maps to 400 with its errorCode.
    const httpStatus =
      result.status === 'preview_ready' || result.status === 'password_required'
        ? statusCode.SUCCESS
        : statusCode.BADREQUEST;

    res.status(httpStatus).json(result);
  });

  /**
   * POST /transaction-logs/statement/confirm — persist the reviewed rows via the
   * existing pipeline (Hash_Dedup makes retries safe).
   */
  confirm = asyncHandler(async (req: CustomRequest, res: Response) => {
    if (!req.user?._id) throw new AuthError(ERROR.LOGIN_FIRST);

    const { bankName, transactions } = req.body as {
      bankName?: string;
      transactions?: CanonicalTransaction[];
    };

    if (!bankName || typeof bankName !== 'string' || bankName.trim().length === 0) {
      throw new ClientError('bankName is required.');
    }
    if (!Array.isArray(transactions) || transactions.length === 0) {
      throw new ClientError('transactions must be a non-empty array.');
    }

    // Revive transactionDate/valueDate from JSON strings to Date objects.
    const revived: CanonicalTransaction[] = transactions.map((t) => ({
      ...t,
      transactionDate: new Date(t.transactionDate),
      ...(t.valueDate ? { valueDate: new Date(t.valueDate) } : {}),
    }));

    const service = new StatementIngestionService(req.user._id);
    const result = await service.confirmImport(bankName.trim(), revived);
    await this.sendResponse(result, res);
  });
}

export { StatementController };
