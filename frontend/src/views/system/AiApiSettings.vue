<template>
  <div class="module-page ai-settings-page">
    <!-- 顶部科技感 Header -->
    <div class="settings-hero-card">
      <div class="hero-left">
        <div class="hero-badge">
          <span class="badge-dot"></span>
          <span>ENTERPRISE AI ENGINE CONFIGURATION</span>
        </div>
        <h2 class="hero-title">AI 智能中枢与 API 统一管理</h2>
        <p class="hero-desc">
          集中式配置 MES 全域智能中枢（Kopilot）的底层 API 基础地址、访问密钥、推理模型与生成参数。支持配置持久化、动态生效与在线连通性测试。
        </p>
      </div>
      <div class="hero-right">
        <el-button type="info" :icon="Refresh" @click="fetchConfig" :loading="loading" :disabled="busy">
          刷新配置
        </el-button>
        <el-button type="success" :icon="Connection" @click="handleTestConnection" :loading="testing" :disabled="!canWrite || busy">
          测试连接
        </el-button>
        <el-button type="primary" :icon="Check" @click="handleSaveConfig" :loading="saving" :disabled="!canWrite || busy">
          保存配置
        </el-button>
      </div>
    </div>

    <!-- 主体分栏区域 -->
    <div class="settings-grid">
      <!-- 左栏：API 核心参数配置卡片 -->
      <div class="settings-main-card">
        <div class="card-header-bar">
          <div class="ch-left">
            <span class="ch-icon">⚙️</span>
            <span class="ch-title">API 接口与模型参数</span>
          </div>
          <el-tag type="success" effect="plain" size="small">实时热生效已启用</el-tag>
        </div>

        <el-form
          ref="formRef"
          :model="form"
          :disabled="!canWrite || busy"
          :rules="rules"
          label-position="top"
          class="settings-form"
          v-loading="loading"
        >
          <!-- 提供商协议 -->
          <el-form-item label="服务提供商 / 接口协议" prop="provider">
            <el-select v-model="form.provider" style="width: 100%" placeholder="选择接口协议">
              <el-option label="OpenAI 兼容接口" value="openai" />
              <el-option label="Ollama (本地私有化部署)" value="ollama" />
            </el-select>
            <div class="form-item-tip">请按模型服务商提供的接口文档配置。</div>
          </el-form-item>

          <!-- API 基础地址 -->
          <el-form-item label="API 基础地址 (Base URL)" prop="baseUrl">
            <el-input
              v-model="form.baseUrl"
              placeholder="例如：https://模型服务地址/v1"
              clearable
            >
              <template #prepend>
                <el-icon><Link /></el-icon>
              </template>
            </el-input>
            <div class="form-item-tip">
              填写服务商提供的基础地址，系统会在后台自动完成端点规范化与 <code>/chat/completions</code> 智能适配。
            </div>
          </el-form-item>

          <!-- API 密钥 -->
          <el-form-item label="API 访问密钥 (API Key)" prop="apiKey">
            <el-input
              v-model="form.apiKey"
              :type="showPassword ? 'text' : 'password'"
              placeholder="留空保留现有密钥；修改服务地址时请重新输入"
              autocomplete="new-password"
              clearable
            >
              <template #prepend>
                <el-icon><Key /></el-icon>
              </template>
              <template #append>
                <el-button :icon="showPassword ? View : Hide" @click="showPassword = !showPassword" />
              </template>
            </el-input>
            <div class="form-item-tip">
              当前脱敏密钥：<code class="code-badge">{{ maskedApiKey || '未配置' }}</code>。留空可保留现有密钥；勾选下方选项可清除密钥。
            </div>
          </el-form-item>

          <el-form-item label="密钥管理">
            <el-checkbox v-model="form.clearApiKey">清除已保存的 API 密钥</el-checkbox>
          </el-form-item>
          <el-form-item label="远程模型调用">
            <el-switch v-model="form.allowRemote" active-text="允许调用远程模型服务" />
            <div class="form-item-tip">启用后，授权查询的数据会发送至您配置的模型服务。</div>
          </el-form-item>

          <!-- 核心推理模型 -->
          <el-form-item label="核心推理模型 (Model)" prop="model">
            <div class="model-input-row">
              <el-select
                v-model="form.model"
                filterable
                allow-create
                default-first-option
                style="flex: 1"
                placeholder="选择或直接输入模型名，使用服务商提供的模型名"
              >
                <el-option
                  v-for="m in modelOptions"
                  :key="m"
                  :label="m"
                  :value="m"
                />
              </el-select>
              <el-button
                type="warning"
                plain
                :icon="Lightning"
                @click="fetchRemoteModels"
                :loading="fetchingModels"
                :disabled="!canWrite || busy"
              >
                探测远程模型
              </el-button>
            </div>
            <div class="form-item-tip">
              请选择服务商实际提供的模型，或使用“探测远程模型”查询。
            </div>
          </el-form-item>

          <el-divider content-position="left">模型推理超参数微调</el-divider>

          <!-- 温度系数与 Token -->
          <div class="form-two-cols">
            <el-form-item label="生成温度 (Temperature)" prop="temperature">
              <div class="slider-box">
                <el-slider
                  v-model="form.temperature"
                  :min="0"
                  :max="1.5"
                  :step="0.05"
                  style="flex: 1; margin-right: 14px"
                />
                <span class="slider-val">{{ form.temperature }}</span>
              </div>
              <div class="form-item-tip">较低温度可以减少输出变化；业务数据和修改仍需人工核对。</div>
            </el-form-item>

            <el-form-item label="核采样概率 (Top P)" prop="topP">
              <div class="slider-box">
                <el-slider
                  v-model="form.topP"
                  :min="0"
                  :max="1"
                  :step="0.05"
                  style="flex: 1; margin-right: 14px"
                />
                <span class="slider-val">{{ form.topP }}</span>
              </div>
              <div class="form-item-tip">控制候选词的概率范围；保存后各入口使用同一配置，默认 0.95。</div>
            </el-form-item>

            <el-form-item label="最大 Token 限制 (Max Tokens)" prop="maxTokens">
              <el-input-number
                v-model="form.maxTokens"
                :min="512"
                :max="32768"
                :step="512"
                style="width: 100%"
              />
              <div class="form-item-tip">单次推理生成的最大长度限制，默认 8192。</div>
            </el-form-item>
          </div>

          <!-- 请求超时 -->
          <el-form-item label="请求超时时间 (秒)" prop="timeoutSeconds">
            <el-input-number
              v-model="timeoutSeconds"
              :min="10"
              :max="180"
              :step="5"
              style="width: 220px"
            />
            <span class="timeout-unit">秒（默认 60 秒，最大 180 秒）</span>
          </el-form-item>

          <div class="form-footer-actions">
            <el-button type="primary" size="large" :icon="Check" @click="handleSaveConfig" :loading="saving" :disabled="!canWrite || busy">
              保存并立即应用到全站
            </el-button>
            <el-button size="large" @click="handleResetDefault">
              恢复生成参数
            </el-button>
          </div>
        </el-form>
      </div>

      <!-- 右栏：连通性状态与监控卡片 -->
      <div class="settings-side-cards">
        <!-- 连通性卡片 -->
        <div class="side-status-card">
          <div class="card-header-bar">
            <div class="ch-left">
              <el-icon class="ch-icon"><Connection /></el-icon>
              <span class="ch-title">API 连通性测试</span>
            </div>
            <span
              v-if="testResult"
              :class="['status-badge', testResult.connected ? 'is-success' : 'is-error']"
            >
              {{ testResult.connected ? '连接正常' : '连接失败' }}
            </span>
          </div>

          <div class="test-body">
            <div v-if="testResult" class="test-result-box">
              <div class="result-metric-row">
                <div class="metric-item">
                  <div class="metric-val text-success">{{ testResult.latencyMs }} ms</div>
                  <div class="metric-lbl">网络往返延迟</div>
                </div>
                <div class="metric-item">
                  <div class="metric-val text-primary">{{ testResult.statusCode }}</div>
                  <div class="metric-lbl">HTTP 状态码</div>
                </div>
              </div>

              <div class="result-feedback-box">
                <div class="rf-title">API 实时应答测试回执：</div>
                <div class="rf-content">
                  {{ testResult.reply || testResult.error || '无文本返回' }}
                </div>
              </div>
            </div>

            <div v-else class="test-empty-box">
              <el-icon class="empty-icon"><Connection /></el-icon>
              <div class="empty-text">点击下方按钮测试当前模型。模型列表可通过左侧“探测远程模型”获取。</div>
            </div>

            <el-button
              type="success"
              style="width: 100%; margin-top: 14px"
              size="large"
              :icon="Connection"
              :loading="testing" :disabled="!canWrite || busy"
              @click="handleTestConnection"
            >
              测试连接与模型
            </el-button>
          </div>
        </div>

        <!-- 部署与热生效说明卡片 -->
        <div class="side-info-card">
          <div class="card-header-bar">
            <div class="ch-left">
              <el-icon class="ch-icon"><Lock /></el-icon>
              <span class="ch-title">配置持久化与安全机制</span>
            </div>
          </div>
          <div class="info-content-list">
            <div class="info-item">
              <span class="info-bullet">●</span>
              <div><strong>数据库持久化：</strong>配置保存在服务器，重启后仍可使用。</div>
            </div>
            <div class="info-item">
              <span class="info-bullet">●</span>
              <div><strong>免重启热重载：</strong>保存成功后，下一次对话将使用新的配置。</div>
            </div>
            <div class="info-item">
              <span class="info-bullet">●</span>
              <div><strong>密钥安全保护：</strong>管理界面仅显示密钥掩码；需要更换时请输入新密钥。</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Link, Key, View, Hide, Connection, Check, Refresh, Lightning, Lock } from '@element-plus/icons-vue';
import { aiAgentApi } from '@/api/aiAgent';
import { useAuthStore } from '@/stores/auth';

const auth = useAuthStore();
const canWrite = computed(() => auth.hasPermission('system:settings:write'));
const loading = ref(false);
const saving = ref(false);
const testing = ref(false);
const fetchingModels = ref(false);
const busy = computed(() => loading.value || saving.value || testing.value || fetchingModels.value);
const showPassword = ref(false);
const maskedApiKey = ref('');
const testResult = ref(null);
const formRef = ref(null);
const modelOptions = ref([]);
const defaults = { provider: 'openai', baseUrl: '', apiKey: '', clearApiKey: false, model: '', temperature: 0.3, topP: 0.95, maxTokens: 8192, timeoutMs: 60000, allowRemote: false };
const form = reactive({ ...defaults });
let requestRevision = 0;
const timeoutSeconds = computed({
  get: () => form.timeoutMs / 1000,
  set: value => {
    const secs = Number(value);
    if (!Number.isFinite(secs)) return;
    form.timeoutMs = Math.min(180000, Math.max(10000, Math.round(secs * 1000)));
  },
});
const rules = {
  baseUrl: [{ required: true, whitespace: true, message: '请输入 API 基础地址', trigger: 'blur' }],
  model: [{ required: true, whitespace: true, message: '请选择或输入模型名', trigger: 'blur' }],
  topP: [{ type: 'number', required: true, min: 0, max: 1, message: 'Top P 必须在 0 至 1 范围内', trigger: 'change' }],
};
const payload = () => ({ ...form, baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim(), model: form.model.trim() });
const currentRequest = () => {
  const revision = ++requestRevision;
  const generation = auth.getSessionGeneration();
  return () => revision === requestRevision && generation === auth.getSessionGeneration();
};
const applyConfig = data => {
  for (const key of Object.keys(defaults)) {
    if (key !== 'apiKey' && key !== 'clearApiKey' && data[key] !== undefined) form[key] = data[key];
  }
  form.apiKey = '';
  form.clearApiKey = false;
  maskedApiKey.value = data.maskedApiKey || '';
  modelOptions.value = form.model ? [form.model] : [];
};
const fetchConfig = async () => {
  if (busy.value || !auth.hasPermission('system:settings:read')) return;
  const isCurrent = currentRequest();
  loading.value = true;
  try {
    const response = await aiAgentApi.getConfig();
    if (isCurrent()) applyConfig(response.data || response);
  } catch (error) {
    if (isCurrent()) ElMessage.error('获取 AI 配置失败：' + error.message);
  } finally {
    if (isCurrent()) loading.value = false;
  }
};
const handleSaveConfig = async () => {
  if (busy.value || !canWrite.value) return;
  const generation = auth.getSessionGeneration();
  if (!await formRef.value?.validate().catch(() => false)) return;
  if (generation !== auth.getSessionGeneration() || busy.value || !canWrite.value) return;
  const isCurrent = currentRequest();
  saving.value = true;
  try {
    await aiAgentApi.saveConfig(payload());
    if (!isCurrent()) return;
    const response = await aiAgentApi.getConfig();
    if (!isCurrent()) return;
    applyConfig(response.data || response);
    testResult.value = null;
    ElMessage.success('AI 配置已保存');
  } catch (error) {
    if (isCurrent()) ElMessage.error('保存失败：' + error.message);
  } finally {
    if (isCurrent()) saving.value = false;
  }
};
const testConfiguration = async (modelsOnly = false) => {
  if (busy.value || !canWrite.value) return;
  const generation = auth.getSessionGeneration();
  const valid = modelsOnly
    ? await formRef.value?.validateField('baseUrl').catch(() => false)
    : await formRef.value?.validate().catch(() => false);
  if (!valid) return;
  if (generation !== auth.getSessionGeneration() || busy.value || !canWrite.value) return;
  const isCurrent = currentRequest();
  const state = modelsOnly ? fetchingModels : testing;
  state.value = true;
  if (!modelsOnly) testResult.value = null;
  try {
    const response = await (modelsOnly
      ? aiAgentApi.fetchModels(payload())
      : aiAgentApi.testConfig(payload()));
    if (!isCurrent()) return;
    const data = response.data || response;
    if (!modelsOnly) testResult.value = data;
    if (Array.isArray(data.availableModels)) {
      modelOptions.value = [...new Set([form.model, ...data.availableModels].filter(value => typeof value === 'string' && value))];
    }
    if (modelsOnly) ElMessage.success(data.message || `已获取 ${modelOptions.value.length} 个模型`);
    else if (data.connected) ElMessage.success(data.message || '连接测试通过');
    else ElMessage.warning(data.message || '未能连接到模型服务');
  } catch (error) {
    if (isCurrent()) ElMessage.error((modelsOnly ? '模型探测失败：' : '测试失败：') + error.message);
  } finally {
    if (isCurrent()) state.value = false;
  }
};
const handleTestConnection = () => testConfiguration();
const fetchRemoteModels = () => testConfiguration(true);
const handleResetDefault = () => {
  if (busy.value || !canWrite.value) return;
  Object.assign(form, { temperature: 0.3, topP: 0.95, maxTokens: 8192, timeoutMs: 60000 });
};
watch(
  [() => auth.user?.id, () => auth.permissionsLoaded, () => auth.hasPermission('system:settings:read')],
  ([userId, loaded, canRead], prev = []) => {
    if (prev.length && userId === prev[0] && loaded === prev[1] && canRead === prev[2]) return;
    requestRevision++;
    Object.assign(form, defaults);
    maskedApiKey.value = '';
    testResult.value = null;
    loading.value = saving.value = testing.value = fetchingModels.value = false;
    fetchConfig();
  },
  { immediate: true, flush: 'sync' }
);
</script>

<style scoped>
.ai-settings-page {
  padding: 18px 24px 36px;
  background: var(--color-bg-page, #f8fafc);
  min-height: calc(100vh - 84px);
  box-sizing: border-box;
}

/* 顶部深邃科技卡片 */
.settings-hero-card {
  background: linear-gradient(135deg, #090d16 0%, #0f172a 60%, #1e293b 100%);
  border-radius: 14px;
  padding: 24px 28px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
  box-shadow: 0 10px 25px -5px rgba(15, 23, 42, 0.25);
}

.hero-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  background: rgba(56, 189, 248, 0.12);
  border: 1px solid rgba(56, 189, 248, 0.3);
  border-radius: 999px;
  color: var(--color-primary-light-3, #38bdf8);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.5px;
  margin-bottom: 8px;
}

.badge-dot {
  width: 6px;
  height: 6px;
  background: var(--color-primary-light-3, #38bdf8);
  border-radius: 50%;
  box-shadow: 0 0 8px var(--color-primary-light-3, #38bdf8);
}

.hero-title {
  margin: 0 0 6px 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--color-on-primary, #ffffff);
}

.hero-desc {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-placeholder, #94a3b8);
  max-width: 720px;
  line-height: 1.5;
}

.hero-right {
  display: flex;
  gap: 12px;
}

/* 网格布局 */
.settings-grid {
  display: grid;
  grid-template-columns: 1fr 380px;
  gap: 20px;
}

/* 卡片通用 */
.settings-main-card,
.side-status-card,
.side-info-card {
  background: var(--color-bg-card, var(--el-bg-color, #ffffff));
  border-radius: 12px;
  border: 1px solid var(--color-border-light, #e2e8f0);
  padding: 20px 24px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.02);
}

.settings-side-cards {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.card-header-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--color-border-lighter, #f1f5f9);
  margin-bottom: 18px;
}

.ch-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ch-icon {
  font-size: 16px;
}

.ch-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--color-text-primary, #0f172a);
}

.form-item-tip {
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
  margin-top: 4px;
  line-height: 1.4;
}

.form-item-tip code,
.code-badge {
  background: var(--color-bg-section, var(--el-fill-color-light, #f1f5f9));
  color: var(--color-primary, #0284c7);
  padding: 1px 5px;
  border-radius: 4px;
  font-family: monospace;
}

.model-input-row {
  display: flex;
  gap: 10px;
  width: 100%;
}

.form-two-cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
}

.slider-box {
  display: flex;
  align-items: center;
}

.slider-val {
  font-size: 14px;
  font-weight: 700;
  color: var(--color-primary, #0284c7);
  width: 36px;
  text-align: right;
}

.timeout-unit {
  margin-left: 10px;
  color: var(--color-text-secondary, #64748b);
  font-size: 13px;
}

.form-footer-actions {
  display: flex;
  gap: 14px;
  margin-top: 24px;
  padding-top: 18px;
  border-top: 1px solid var(--color-border-lighter, #f1f5f9);
}

/* 连通性测试面板 */
.status-badge {
  font-size: 11.5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
}

.status-badge.is-success {
  background: var(--color-success-light, #dcfce7);
  color: var(--color-success, #15803d);
}

.status-badge.is-error {
  background: var(--color-danger-light, #fee2e2);
  color: var(--color-danger, #b91c1c);
}

.test-body {
  display: flex;
  flex-direction: column;
}

.result-metric-row {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  background: var(--color-bg-section, var(--el-fill-color-light, #f8fafc));
  padding: 12px;
  border-radius: 8px;
  margin-bottom: 12px;
  text-align: center;
}

.metric-val {
  font-size: 18px;
  font-weight: 800;
}

.metric-lbl {
  font-size: 11px;
  color: var(--color-text-secondary, #64748b);
  margin-top: 2px;
}

.text-success { color: var(--color-success, #16a34a); }
.text-primary { color: var(--color-primary, #0284c7); }
.text-purple { color: var(--color-primary, #9333ea); }

.result-feedback-box {
  background: var(--color-bg-section, var(--el-fill-color-light, #f1f5f9));
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 12px;
}

.rf-title {
  font-weight: 700;
  color: var(--color-text-regular, #334155);
  margin-bottom: 4px;
}

.rf-content {
  color: var(--color-text-primary, #0f172a);
  word-break: break-all;
  line-height: 1.4;
  max-height: 120px;
  overflow-y: auto;
}

.test-empty-box {
  padding: 24px 16px;
  text-align: center;
  background: var(--color-bg-section, var(--el-fill-color-light, #f8fafc));
  border-radius: 8px;
  border: 1px dashed var(--color-border-base, #cbd5e1);
}

.empty-icon {
  font-size: 28px;
  margin-bottom: 8px;
}

.empty-text {
  font-size: 12.5px;
  color: var(--color-text-secondary, #64748b);
  line-height: 1.4;
}

/* 说明信息列表 */
.info-content-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.info-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12.5px;
  color: var(--color-text-regular, #334155);
  line-height: 1.5;
}

.info-bullet {
  color: var(--color-primary, #0284c7);
  font-size: 10px;
  margin-top: 2px;
}
@media (max-width: 1100px) {
  .settings-grid { grid-template-columns: minmax(0, 1fr); }
  .settings-hero-card, .hero-right { flex-wrap: wrap; gap: 12px; }
}
@media (max-width: 600px) {
  .ai-settings-page { padding: 12px; }
  .form-two-cols { grid-template-columns: minmax(0, 1fr); }
  .form-footer-actions { flex-wrap: wrap; }
}
</style>
