import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useAuthStore } from '@/stores/auth';
import { AI_MESSAGE_LIMIT, useAiAgentStore } from '@/stores/aiAgent';

export function useAiChatSurface(visible = ref(true)) {
  const auth = useAuthStore();
  const aiAgent = useAiAgentStore();
  const {
    messages,
    loading,
    operationStates,
    historyLoading,
    historyLoaded,
    historyError,
    historyHasMore,
    clearingHistory,
  } = storeToRefs(aiAgent);
  const input = ref('');
  const focused = ref(false);
  const scrollRef = ref(null);
  const messagesRef = ref(null);
  const welcomeRef = ref(null);
  const textareaRef = ref(null);
  const nearBottom = ref(true);
  const userName = computed(
    () =>
      auth.realName || auth.user?.realName || auth.user?.name || auth.user?.username || '当前用户'
  );
  const userAvatar = computed(() => auth.user?.avatar || '');
  const userInitial = computed(() => userName.value.slice(0, 1).toUpperCase());
  const canOperate = computed(
    () => auth.isAuthenticated && auth.permissionsLoaded && !clearingHistory.value
  );
  const canSend = computed(
    () => canOperate.value && !loading.value && (!historyLoading.value || historyLoaded.value)
  );
  let observer;
  let mounted = false;
  let detachSurface;

  function scrollToBottom() {
    const element = scrollRef.value;
    if (element) element.scrollTop = element.scrollHeight;
  }

  function handleUserScroll() {
    const element = scrollRef.value;
    if (element)
      nearBottom.value = element.scrollHeight - element.scrollTop - element.clientHeight <= 60;
  }

  function syncContent() {
    observer?.disconnect();
    if (!mounted || !visible.value) return;
    if (typeof ResizeObserver !== 'undefined') {
      observer ||= new ResizeObserver(() => {
        if (visible.value && nearBottom.value) scrollToBottom();
      });
      for (const element of [messagesRef.value, welcomeRef.value]) {
        if (element) observer.observe(element);
      }
    }
    if (nearBottom.value) scrollToBottom();
  }

  function resizeTextarea() {
    const element = textareaRef.value;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
  }

  async function send() {
    const query = input.value.trim();
    if (!query || !canSend.value) return;
    if (query.length > AI_MESSAGE_LIMIT) {
      ElMessage.error('消息最多支持 8000 个字符');
      return;
    }
    const owner = aiAgent.owner;
    const generation = auth.getSessionGeneration();
    nearBottom.value = true;
    input.value = '';
    if (textareaRef.value) textareaRef.value.style.height = 'auto';
    try {
      return await aiAgent.send(query, userName.value);
    } catch (error) {
      if (
        mounted &&
        visible.value &&
        owner === aiAgent.owner &&
        generation === auth.getSessionGeneration()
      ) {
        ElMessage.error(error.message || 'AI 助手处理失败');
      }
    }
  }

  async function runOperation(operationId, action) {
    if (!canOperate.value) return;
    const owner = aiAgent.owner;
    const generation = auth.getSessionGeneration();
    try {
      return await aiAgent[action](operationId);
    } catch (error) {
      if (
        mounted &&
        visible.value &&
        owner === aiAgent.owner &&
        generation === auth.getSessionGeneration()
      ) {
        ElMessage.error(error.message || '操作结果暂未核实，请再次核对');
      }
    }
  }

  const confirmOperation = (operationId) => runOperation(operationId, 'confirmOperation');
  const recoverOperation = (operationId) => runOperation(operationId, 'recoverOperation');
  const reloadHistory = () => aiAgent.loadHistory();
  async function loadMoreHistory() {
    const element = scrollRef.value;
    const height = element?.scrollHeight || 0;
    const position = element?.scrollTop || 0;
    nearBottom.value = false;
    await aiAgent.loadMoreHistory();
    await nextTick();
    if (element && mounted) element.scrollTop = position + element.scrollHeight - height;
  }

  function selectPrompt(prompt) {
    if (!canSend.value) return;
    input.value = prompt;
    return send();
  }

  async function selectCandidate(code) {
    if (!canOperate.value || typeof code !== 'string' || !code.trim()) return;
    const value = [input.value.trim(), code.trim()].filter(Boolean).join(' ');
    if (value.length > AI_MESSAGE_LIMIT) return;
    input.value = value;
    await nextTick();
    resizeTextarea();
    textareaRef.value?.focus();
  }

  function handleEnterPress(event) {
    if (event.isComposing || event.keyCode === 229 || event.shiftKey) return;
    event.preventDefault();
    return send();
  }

  watch([messages, loading, visible], syncContent, { flush: 'post' });
  watch(
    // The store clears synchronously during readiness changes. A fresh snapshot
    // also reloads when that owner returns to its prior value in the same tick.
    () => [visible.value, aiAgent.owner],
    () => {
      if (mounted && visible.value) aiAgent.loadHistory();
    },
    { flush: 'post' }
  );
  watch(
    () => aiAgent.owner,
    () => {
      input.value = '';
      focused.value = false;
      nearBottom.value = true;
    },
    { flush: 'sync' }
  );
  onMounted(async () => {
    mounted = true;
    detachSurface = aiAgent.attachSurface();
    await nextTick();
    syncContent();
    if (mounted && visible.value) aiAgent.loadHistory();
  });
  onUnmounted(() => {
    mounted = false;
    observer?.disconnect();
    observer = undefined;
    detachSurface?.();
    detachSurface = undefined;
  });

  return {
    aiAgent,
    maxMessageLength: AI_MESSAGE_LIMIT,
    messages,
    loading,
    historyLoading,
    historyError,
    historyHasMore,
    clearingHistory,
    operationStates,
    input,
    focused,
    canSend,
    canOperate,
    userName,
    userAvatar,
    userInitial,
    scrollRef,
    messagesRef,
    welcomeRef,
    textareaRef,
    send,
    confirmOperation,
    recoverOperation,
    reloadHistory,
    loadMoreHistory,
    selectPrompt,
    selectCandidate,
    handleEnterPress,
    resizeTextarea,
    handleUserScroll,
  };
}
