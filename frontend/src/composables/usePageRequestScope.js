import {
  getCurrentInstance,
  getCurrentScope,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onScopeDispose,
} from 'vue';

// A response belongs to the activation and latest request that started it.
// Re-entering a cached page must not revive callbacks from its previous visit.
export function usePageRequestScope({ onResume, onLeave } = {}) {
  let state = 'active';
  let activation = 0;
  const requests = new Map();

  const start = (key) => {
    if (state !== 'active') return () => false;
    const request = (requests.get(key) || 0) + 1;
    const currentActivation = activation;
    requests.set(key, request);
    return () =>
      state === 'active' && activation === currentActivation && requests.get(key) === request;
  };

  const invalidate = () => {
    activation += 1;
    requests.clear();
  };

  const stop = (nextState) => {
    if (state === 'disposed') return;
    const leaving = state === 'active';
    state = nextState;
    if (leaving) {
      invalidate();
      onLeave?.();
    }
  };

  const dispose = () => stop('disposed');
  if (getCurrentScope()) onScopeDispose(dispose);
  if (getCurrentInstance()) {
    onBeforeUnmount(dispose);
    onDeactivated(() => stop('inactive'));
    onActivated(() => {
      if (state !== 'inactive') return;
      state = 'active';
      onResume?.();
    });
  }

  return { start, invalidate };
}
