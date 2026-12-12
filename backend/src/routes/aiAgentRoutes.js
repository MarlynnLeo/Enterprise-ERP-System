/**
 * aiAgentRoutes.js
 * @description Kacon ERP 内置 AI Agent 路由与集中式 API 配置管理
 */

const express = require('express');
const router = express.Router();
const aiAgentController = require('../controllers/business/ai/aiAgentController');
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const { aiLimiter } = require('../middleware/rateLimiter');

router.use(['/chat', '/history', '/sessions', '/operations'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// 对话、会话列表与历史
router.post('/chat', authenticateToken, aiLimiter, aiAgentController.chat);
router.get('/sessions', authenticateToken, aiAgentController.listSessions);
router.post('/sessions', authenticateToken, aiAgentController.createSession);
router.delete('/sessions/:generation', authenticateToken, aiAgentController.deleteSession);
router.get('/history', authenticateToken, aiAgentController.getHistory);
router.delete('/history', authenticateToken, aiAgentController.clearHistory);

// 管理员写 SQL 二次确认 / 取消 / 查询回执
router.post(
  '/operations/:id/confirm',
  authenticateToken,
  aiLimiter,
  aiAgentController.confirmOperation
);
router.post('/operations/:id/cancel', authenticateToken, aiAgentController.cancelOperation);
router.get('/operations/:id', authenticateToken, aiAgentController.getOperation);

// API 集中配置管理接口
router.get(
  '/config',
  authenticateToken,
  requirePermission('system:settings:read'),
  aiAgentController.getConfig
);
router.post(
  '/config',
  authenticateToken,
  requirePermission('system:settings:write'),
  aiAgentController.saveConfig
);
router.post(
  '/config/test',
  authenticateToken,
  requirePermission('system:settings:write'),
  aiLimiter,
  aiAgentController.testConfig
);
router.post(
  '/config/models',
  authenticateToken,
  requirePermission('system:settings:write'),
  aiLimiter,
  aiAgentController.fetchModels
);

module.exports = router;
