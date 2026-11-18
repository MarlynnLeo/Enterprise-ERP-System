/**
 * aiAgentRoutes.js
 * @description AI Agent 业务路由与集中式 API 配置管理
 */

const express = require('express');
const router = express.Router();
const aiAgentController = require('../controllers/business/ai/aiAgentController');
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const { aiLimiter } = require('../middleware/rateLimiter');

router.use(['/chat', '/history', '/operations'], (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// 对话接口，校验登录 token
router.post('/chat', authenticateToken, aiLimiter, aiAgentController.chat);
router.get('/history', authenticateToken, aiAgentController.getHistory);
router.delete('/history', authenticateToken, aiAgentController.clearHistory);
router.post('/history/import', authenticateToken, aiLimiter, aiAgentController.importHistory);
router.post(
  '/operations/:id/confirm',
  authenticateToken,
  aiLimiter,
  aiAgentController.confirmOperation
);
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
