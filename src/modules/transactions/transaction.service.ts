import dayjs from 'dayjs';
import { ClientError, CustomError } from '../../shared/core/ApiError';
import { Category } from './models/category.model';
import { Labels } from './models/labels.model';
import {
  ITransactionLogs,
  ITransactionPayload,
  TransactionLogs,
} from './models/transaction-logs.model';
import { common } from '../../utils/common';
import { pagination } from '../../utils/pagination';
import { FilterQuery, PipelineStage, Types } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { createTransactionHash } from './utils/hashMap';
import { normalizeBankName } from './banks/bank-name';
class TransactionLogsService {
  private userId: Types.ObjectId;
  constructor(userId: Types.ObjectId) {
    this.userId = userId;
  }

  // Delegates to the shared, pure hash util so the Excel/JSON and PDF import
  // paths produce identical dedup hashes (Task 8). Behavior is unchanged.
  private createHashMap = (log: ITransactionPayload): string => createTransactionHash(log);

  private upsertLabels = async (transactions: ITransactionLogs[], userId: Types.ObjectId) => {
    const labelSet = new Set<string>();

    // 1. Collect all unique labels from transactions
    for (const tx of transactions) {
      if (Array.isArray(tx.label)) {
        for (const label of tx.label) {
          labelSet.add(label.toLowerCase());
        }
      }
    }

    const uniqueLabels = Array.from(labelSet);
    if (!uniqueLabels.length) return;

    // 2. Fetch existing labels from DB
    const existingLabels = await Labels.find({
      createdBy: userId,
      labelName: { $in: uniqueLabels },
    }).lean();

    const existingLabelNames = new Set(
      existingLabels.map((label) => label.labelName.toLowerCase())
    );

    // 3. Find new labels not in DB
    const newLabels = uniqueLabels.filter((label) => !existingLabelNames.has(label));

    if (newLabels.length > 0) {
      const operations = newLabels.map((labelName) => ({
        updateOne: {
          filter: { labelName, createdBy: userId },
          update: {
            $setOnInsert: {
              labelName,
              createdBy: userId,
            },
          },
          upsert: true,
        },
      }));

      await Labels.bulkWrite(operations);
    }
  };

  private cleanAmount = (amount?: string | number): number => {
    if (!amount) return 0;
    const numeric = amount.toString().replace(/[^0-9.-]+/g, ''); // removes commas, spaces, etc.
    return parseFloat(numeric) || 0;
  };

  async uploadLogsFromFile(logs: ITransactionPayload[], bankName: string) {
    if (!Array.isArray(logs) || logs.length === 0) {
      throw new ClientError('Rows array is required and must not be empty.');
    }
    if (!bankName || typeof bankName !== 'string' || bankName.trim().length === 0) {
      throw new ClientError('Bank name is required and must be a non-empty string.');
    }
    const canonicalBankName = normalizeBankName(bankName);

    const hashMappedLogs = logs.map((log) => ({
      ...log,
      hashMap: this.createHashMap(log),
    }));

    const incomingHashes = hashMappedLogs.map((log) => log.hashMap);

    const duplicates = await TransactionLogs.find({
      userId: this.userId,
      hashMap: { $in: incomingHashes },
    }).select('hashMap');

    const existingHashSet = new Set(duplicates.map((dup) => dup.hashMap));

    const uniqueLogs = hashMappedLogs.filter((log) => !existingHashSet.has(log.hashMap));

    let uploadKey: string | null = null;

    if (uniqueLogs.length > 0) {
      uploadKey = uuidv4();
      await TransactionLogs.insertMany(
        uniqueLogs.map((log) => {
          const isCredit = !(log.withdrawlAmount?.toString().trim().length > 0);
          const rawAmount = isCredit ? log.depositAmount : log.withdrawlAmount;

          return {
            userId: this.userId,
            transactionDate: common.parseFlexibleDate(log.date),
            narration: log.narration,
            amount: this.cleanAmount(rawAmount),
            uploadKey,
            isCredit: log.withdrawlAmount?.toString().length > 0 ? false : true,
            isCash: log.isCash ?? false,
            bankName: canonicalBankName,
            hashMap: log.hashMap,
          };
        })
      );
    }

    return {
      inserted: uniqueLogs.length,
      skipped: logs.length - uniqueLogs.length,
      uploadKey,
    };
  }

  async previewUploadFromFile(rows: ITransactionPayload[], bankName: string) {
    if (!Array.isArray(rows) || rows.length === 0) {
      throw new ClientError('Rows array is required and must not be empty.');
    }
    if (!bankName || typeof bankName !== 'string' || bankName.trim().length === 0) {
      throw new ClientError('Bank name is required and must be a non-empty string.');
    }

    const hashMappedRows = rows.map((row) => ({
      ...row,
      hashMap: this.createHashMap(row),
    }));

    const incomingHashes = hashMappedRows.map((row) => row.hashMap);

    const duplicates = await TransactionLogs.find({
      userId: this.userId,
      hashMap: { $in: incomingHashes },
    }).select('hashMap');

    const existingHashSet = new Set(duplicates.map((dup) => dup.hashMap));

    const toInsert = hashMappedRows.filter((row) => !existingHashSet.has(row.hashMap));
    const toSkip = hashMappedRows.filter((row) => existingHashSet.has(row.hashMap));

    return { toInsert, toSkip };
  }

  async fetchTransactionLogs(
    page: number,
    limit: number,
    amount?: string,
    dateFrom?: string,
    dateTo?: string,
    bankName?: string,
    transactionType?: string,
    type?: string,
    labels?: string,
    category?: string,
    keyword?: string,
    uploadKey?: string
  ) {
    const query: PipelineStage[] = [];
    const matchQuery: FilterQuery<ITransactionLogs> = { userId: this.userId, status: 'PENDING' };
    if (uploadKey) matchQuery.uploadKey = uploadKey;
    if (amount) matchQuery.amount = Number(amount);
    if (bankName) matchQuery.bankName = { $regex: bankName, $options: 'i' };

    if (transactionType && transactionType === 'online') matchQuery.isCash = false;
    if (transactionType && transactionType === 'cash') matchQuery.isCash = true;

    if (type && type === 'debit') matchQuery.isCredit = false;
    if (type && type === 'credit') matchQuery.isCredit = true;

    if (labels && labels.length > 0) matchQuery.label = { $in: labels };
    if (category && category.length > 0) {
      const categoryArr = Array.isArray(category) ? category : [category];
      const hasUncategorized = categoryArr.includes('Uncategorized');
      const otherCategories = categoryArr.filter((c: string) => c !== 'Uncategorized');

      if (hasUncategorized && otherCategories.length > 0) {
        matchQuery.$or = [
          { category: { $exists: false } },
          { category: null },
          { category: '' },
          { category: 'Others' },
          { category: { $in: otherCategories } },
        ];
      } else if (hasUncategorized) {
        matchQuery.$or = [
          { category: { $exists: false } },
          { category: null },
          { category: '' },
          { category: 'Others' },
        ];
      } else {
        matchQuery.category = { $in: categoryArr };
      }
    }

    if (dateFrom || dateTo) {
      matchQuery.transactionDate = {};
      if (dateFrom) matchQuery.transactionDate.$gte = new Date(dateFrom);

      if (dateTo) matchQuery.transactionDate.$lte = new Date(dateTo);
    }

    if (keyword && keyword.length > 0) {
      matchQuery.$or = [
        { narration: { $regex: keyword, $options: 'i' } },
        { notes: { $regex: keyword, $options: 'i' } },
        { category: { $regex: keyword, $options: 'i' } },
        { bankName: { $regex: keyword, $options: 'i' } },
        { amount: keyword },
      ];
    }
    query.push({ $match: matchQuery });
    query.push({ $sort: { transactionDate: -1 } });

    const results = await pagination.add(TransactionLogs, query, page, limit);
    return results;
  }

  async getUploadKey() {
    // group the logs by uploadKey in which status is Pending and return the upload keys along with their corresponding log counts
    const uploadKeyCounts = await TransactionLogs.aggregate([
      { $match: { userId: this.userId, status: 'PENDING' } },
      { $group: { _id: '$uploadKey', count: { $sum: 1 } } },
      { $project: { uploadKey: '$_id', count: 1 } },
    ]);
    return uploadKeyCounts;
  }

  async updateBulkLogs(transactions: ITransactionLogs[], uploadKey: string, bankName?: string) {
    if (!Array.isArray(transactions) || transactions.length === 0) {
      throw new CustomError('No transactions provided for update.');
    }

    const bulkOps = transactions.map((tx: ITransactionLogs) => ({
      updateOne: {
        filter: { _id: common.convertToObjectId(tx._id), uploadKey, userId: this.userId },
        update: {
          $set: {
            ...(tx.notes !== undefined && { notes: tx.notes }),
            ...(tx.label !== undefined && { label: tx.label }),
            ...(tx.category !== undefined && { category: tx.category }),
            updatedAt: new Date(),
          },
        },
      },
    }));
    await TransactionLogs.bulkWrite(bulkOps);

    if (bankName && bankName.length > 0) {
      await TransactionLogs.updateMany({ uploadKey, userId: this.userId }, { $set: { bankName } });
    }
    return 'Transactions updated successfully.';
  }

  async updateSingleLog(id: string, transaction: ITransactionLogs) {
    const transactionLog = await TransactionLogs.findOne({
      _id: common.convertToObjectId(id),
      userId: this.userId,
    });
    if (!transactionLog) {
      throw new CustomError('Transaction log not found.');
    }

    if (transaction.label && transaction.label.length > 0) {
      // Insert unique labels into the Labels collection
      await this.upsertLabels([transaction], this.userId);
    }

    if (transaction.category && transaction.category.length > 0) {
      // Insert unique categories into the Category collection
      const categoryName = transaction.category.toLocaleLowerCase();
      const existing = await Category.findOne({ categoryName, createdBy: this.userId });
      if (!existing) {
        await Category.create({ categoryName, createdBy: this.userId });
      }
    }

    const updatedTransaction = await TransactionLogs.findOneAndUpdate(
      { _id: common.convertToObjectId(id), userId: this.userId },
      {
        $set: {
          ...(transaction.notes !== undefined && { notes: transaction.notes }),
          ...(transaction.category !== undefined && { category: transaction.category }),
          ...(transaction.label !== undefined && { label: transaction.label }),
          ...(transaction.isCredit === false && { isCredit: false }),
          ...(transaction.isCredit === true && { isCredit: true }),
        },
      },
      { new: true }
    );
    if (!updatedTransaction) {
      throw new CustomError('Failed to update transaction log.');
    }
    return updatedTransaction;
  }

  async syncTransactionsWithDB(transactions: ITransactionLogs[], page: number, limit: number) {
    if (!transactions.length) throw new CustomError('No transactions found');
    await this.upsertLabels(transactions, this.userId);

    // 2. Prepare transaction upserts
    const txOperations = transactions.map((tx) => ({
      updateOne: {
        filter: { _id: tx._id, userId: this.userId },
        update: {
          $set: {
            ...tx,
            userId: this.userId,
          },
        },
        upsert: true,
      },
    }));

    const updatedTransactions = await TransactionLogs.bulkWrite(txOperations);
    if (!updatedTransactions)
      throw new CustomError('Something went wrong while syncing transactions');
    else return await this.fetchTransactionLogs(page, limit);
  }

  async listLabelsService() {
    const labels = await Labels.find({ createdBy: this.userId });
    return labels;
  }

  async listCategoriesService() {
    const categories = await Category.find({ createdBy: this.userId });
    return categories;
  }

  /**
   * Distinct bank names the user already has on their transactions. Used by the
   * client's bank selector (PDF import) so the user picks a consistent name
   * rather than free-typing (avoids "IDFC" vs "Idfc First Bank" duplication).
   * Read-only; empty/blank names are filtered out.
   */
  async getDistinctBankNames(): Promise<string[]> {
    const names: string[] = await TransactionLogs.distinct('bankName', { userId: this.userId });
    return names
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      .sort((a, b) => a.localeCompare(b));
  }

  async deleteAllTransactionsService() {
    await Category.deleteMany({ createdBy: this.userId });
    await Labels.deleteMany({ createdBy: this.userId });
    await TransactionLogs.deleteMany({ userId: this.userId });
    return 'Logs deleted successfully';
  }

  async addCashMemoService(transaction: ITransactionLogs) {
    const newTransaction = new TransactionLogs({
      ...transaction,
      transactionDate: dayjs(transaction.transactionDate, 'DD/MM/YYYY').toDate(),
      userId: this.userId,
      isCash: true,
    });

    const loggedTransaction = await newTransaction.save();
    if (!loggedTransaction)
      throw new CustomError('Something went wrong while adding the transaction');
    return loggedTransaction;
  }
}

export { TransactionLogsService };
