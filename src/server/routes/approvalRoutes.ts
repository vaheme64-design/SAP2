import express, { Request, Response } from 'express';
import {
  ApprovalWorkflowError,
  cancelApprovalRequest,
  decideApprovalStep,
  getApprovalOverview,
  getApprovalRequestById,
  listApprovalRequests,
  listApprovalRules,
  toggleApprovalRule,
  upsertApprovalRule,
} from '../services/approvalWorkflowService';

export interface ApprovalRouterContext {
  invalidateAllApiReadCache: () => void;
}

function sendApprovalError(res: Response, err: unknown, fallbackMessage: string) {
  if (err instanceof ApprovalWorkflowError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
    });
  }
  return res.status(500).json({
    success: false,
    code: 'APPROVAL_INTERNAL_ERROR',
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

function extractActor(req: Request): { name: string; ref?: string } {
  const anyReq = req as any;
  const authUser = anyReq.user || anyReq.authUser || null;
  const body = req.body || {};
  const name = String(
    body.actorName ||
      body.updatedByName ||
      authUser?.displayName ||
      authUser?.name ||
      'کاربر فعال سیستم',
  ).trim();
  const ref = String(
    body.actorRef || body.actorUserId || authUser?.uid || authUser?.id || '',
  ).trim();
  return { name: name || 'کاربر فعال سیستم', ref: ref || undefined };
}

export function createApprovalRouter(ctx: ApprovalRouterContext): express.Router {
  const router = express.Router();

  router.get('/overview', async (_req: Request, res: Response) => {
    try {
      const data = await getApprovalOverview();
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در دریافت خلاصه وضعیت کارتابل تایید.');
    }
  });

  router.get('/rules', async (req: Request, res: Response) => {
    try {
      const documentType = typeof req.query.documentType === 'string' ? req.query.documentType : undefined;
      const onlyActive = req.query.onlyActive === 'true' || req.query.onlyActive === '1';
      const data = await listApprovalRules({ documentType, onlyActive });
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در دریافت قوانین گردش‌کار تایید.');
    }
  });

  router.post('/rules', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const data = await upsertApprovalRule({
        ...(req.body || {}),
        updatedByName: actor.name,
      });
      ctx.invalidateAllApiReadCache();
      return res.status(201).json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در ایجاد قانون تایید.');
    }
  });

  router.put('/rules/:id', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const data = await upsertApprovalRule({
        ...(req.body || {}),
        id: req.params.id,
        updatedByName: actor.name,
      });
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در به‌روزرسانی قانون تایید.');
    }
  });

  router.patch('/rules/:id/toggle', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const isActive = Boolean(req.body?.isActive);
      const data = await toggleApprovalRule(req.params.id, isActive, actor.name);
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در تغییر وضعیت فعال بودن قانون تایید.');
    }
  });

  router.get('/requests', async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const documentType = typeof req.query.documentType === 'string' ? req.query.documentType : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const data = await listApprovalRequests({ status, documentType, search, limit });
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در دریافت لیست درخواست‌های کارتابل تایید.');
    }
  });

  router.get('/requests/:id', async (req: Request, res: Response) => {
    try {
      const data = await getApprovalRequestById(req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در دریافت جزئیات درخواست تایید.');
    }
  });

  router.post('/requests/:id/decide', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const result = await decideApprovalStep(req.params.id, {
        ...(req.body || {}),
        actorName: actor.name,
        actorRef: actor.ref,
      });
      ctx.invalidateAllApiReadCache();
      return res.json({
        success: true,
        data: result.request,
        executed: result.executed,
        executionResult: result.executionResult,
      });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در ثبت تصمیم تایید یا رد درخواست.');
    }
  });

  router.post('/requests/:id/cancel', async (req: Request, res: Response) => {
    try {
      const actor = extractActor(req);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const data = await cancelApprovalRequest(req.params.id, actor.name, reason);
      ctx.invalidateAllApiReadCache();
      return res.json({ success: true, data });
    } catch (err) {
      return sendApprovalError(res, err, 'خطا در لغو درخواست تایید.');
    }
  });

  return router;
}
