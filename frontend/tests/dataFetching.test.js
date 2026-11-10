import { defineComponent, effectScope, h, KeepAlive, nextTick, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { usePaginatedFetching, useFormSubmit } from '@/composables/useDataFetching';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { clearAllRequestCaches } from '@/utils/requestOptimizer';
import { ElMessage } from 'element-plus/es/components/message/index';

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('@/utils/requestOptimizer', () => ({ clearAllRequestCaches: vi.fn() }));
const scopes = [];
const pages = [];
const scoped = (factory) => {
  const scope = effectScope();
  scopes.push(scope);
  return scope.run(factory);
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const result = (id) => ({ data: { items: [{ id }], total: 1 } });
const keptAlive = (factory) => {
  const visible = ref(true);
  let state;
  let closed = false;
  const Page = defineComponent({
    name: 'RequestOwnerPage',
    setup() {
      state = factory();
      return () => h('div', 'page');
    },
  });
  const Away = defineComponent({ name: 'OtherPage', setup: () => () => h('div', 'away') });
  const wrapper = mount(
    defineComponent({
      setup: () => () => h(KeepAlive, null, { default: () => (visible.value ? h(Page) : h(Away)) }),
    })
  );
  const close = () => {
    if (!closed) {
      closed = true;
      wrapper.unmount();
    }
  };
  pages.push(close);
  return {
    state,
    close,
    async leave() {
      visible.value = false;
      await nextTick();
    },
    async resume() {
      visible.value = true;
      await nextTick();
    },
  };
};

afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop());
  pages.splice(0).forEach((close) => close());
});

describe('paginated read lifecycle', () => {
  test('evaluates current filters even while the same page is loading', async () => {
    const filter = ref('old'),
      oldRead = deferred(),
      newRead = deferred();
    const loader = vi.fn(() => (filter.value === 'old' ? oldRead.promise : newRead.promise));
    const state = scoped(() => usePaginatedFetching(loader));
    const oldRequest = state.fetchData();
    filter.value = 'new';
    const newRequest = state.fetchData();
    expect(loader).toHaveBeenCalledTimes(2);
    newRead.resolve(result('new'));
    await newRequest;
    oldRead.resolve(result('old'));
    await oldRequest;
    expect(state.data.value).toEqual([{ id: 'new' }]);
  });

  test('ignores errors and loading cleanup from an obsolete request', async () => {
    const oldRead = deferred(),
      newRead = deferred();
    const loader = vi
      .fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise);
    const state = scoped(() => usePaginatedFetching(loader));
    const oldRequest = state.fetchData({ status: 'old' }).catch(() => {});
    const newRequest = state.fetchData({ status: 'new' });
    oldRead.reject(new Error('old failure'));
    await oldRequest;
    expect(state.loading.value).toBe(true);
    expect(state.error.value).toBeNull();
    expect(ElMessage.error).not.toHaveBeenCalled();
    newRead.resolve(result('new'));
    await newRequest;
  });

  test('does not apply results after the owning page is disposed', async () => {
    const response = deferred();
    const scope = effectScope();
    const loader = vi.fn(() => response.promise);
    const state = scope.run(() => usePaginatedFetching(loader));
    const request = state.fetchData();
    scope.stop();
    expect(state.loading.value).toBe(false);
    expect(await state.fetchData()).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    response.resolve(result('late'));
    await request;
    expect(state.data.value).toEqual([]);
  });
});

test('a repeated submit while saving does not create a second business document', async () => {
  const saved = deferred();
  const write = vi.fn(() => saved.promise);
  const onSuccess = vi.fn();
  const form = scoped(() => useFormSubmit(write, { onSuccess }));
  const first = form.submit({ quantity: 1 });
  const second = form.submit({ quantity: 1 });
  expect(write).toHaveBeenCalledTimes(1);
  saved.resolve({ id: 1 });
  await Promise.all([first, second]);
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

describe('form submission ownership', () => {
  test('disposing a page during validation prevents a later business write', async () => {
    const validation = deferred();
    const write = vi.fn();
    const form = scoped(() => useFormSubmit(write));
    const request = form.submit({ quantity: 1 }, { validate: () => validation.promise });
    scopes.at(-1).stop();
    validation.resolve(true);
    expect(await request).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  test('returning to a cached page does not revive validation from its previous visit', async () => {
    const validation = deferred();
    const write = vi.fn();
    const page = keptAlive(() => useFormSubmit(write));
    const request = page.state.submit({ quantity: 1 }, { validate: () => validation.promise });
    await page.leave();
    await page.resume();
    validation.resolve(true);
    expect(await request).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(page.state.loading.value).toBe(false);
  });

  test('an old committed write cannot close a form opened after reactivation', async () => {
    const saved = deferred();
    const write = vi.fn(() => saved.promise);
    const onSuccess = vi.fn();
    const page = keptAlive(() => useFormSubmit(write, { onSuccess }));
    const request = page.state.submit({ quantity: 1 });
    await page.leave();
    await page.resume();
    saved.resolve({ id: 7 });
    expect(await request).toEqual({ id: 7 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(ElMessage.success).not.toHaveBeenCalled();
    expect(page.state.loading.value).toBe(false);
  });

  test('closing and reopening a dialog during validation does not save the new record', async () => {
    const validation = deferred();
    const record = ref(1);
    const write = vi.fn();
    const form = scoped(() => useFormSubmit(write, {
      captureSession: () => {
        const submittedRecord = record.value;
        return () => record.value === submittedRecord;
      },
    }));
    const request = form.submit({ id: 1 }, { validate: () => validation.promise });
    record.value = 2;
    validation.resolve(true);
    expect(await request).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  test('a stale failure does not overwrite the active form or display an old error', async () => {
    const saved = deferred();
    const failure = new Error('old write failed');
    const onError = vi.fn();
    const page = keptAlive(() => useFormSubmit(() => saved.promise, { onError }));
    const request = page.state.submit({ quantity: 1 }).catch(error => error);
    await page.leave();
    await page.resume();
    saved.reject(failure);
    expect(await request).toBe(failure);
    expect(page.state.error.value).toBeNull();
    expect(onError).not.toHaveBeenCalled();
    expect(ElMessage.error).not.toHaveBeenCalled();
  });
});

describe('shared page request ownership', () => {
  test('an inactive start never becomes current after real KeepAlive reactivation', async () => {
    const onLeave = vi.fn(),
      onResume = vi.fn();
    const page = keptAlive(() => usePageRequestScope({ onLeave, onResume }));
    expect(onResume).not.toHaveBeenCalled();
    const firstVisit = page.state.start('materials');
    expect(firstVisit()).toBe(true);
    await page.leave();
    const hiddenRequest = page.state.start('materials');
    expect(firstVisit()).toBe(false);
    expect(hiddenRequest()).toBe(false);
    expect(onLeave).toHaveBeenCalledTimes(1);
    await page.resume();
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(firstVisit()).toBe(false);
    expect(hiddenRequest()).toBe(false);
    const secondVisit = page.state.start('materials');
    expect(secondVisit()).toBe(true);
    await page.leave();
    page.close();
    expect(onLeave).toHaveBeenCalledTimes(2);
    expect(secondVisit()).toBe(false);
    expect(page.state.start('materials')()).toBe(false);
  });

  test('ordinary effect scopes dispose ownership without registering component hooks', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onLeave = vi.fn(),
      onResume = vi.fn();
    const scope = effectScope();
    const owner = scope.run(() => usePageRequestScope({ onLeave, onResume }));
    const current = owner.start('list');
    expect(current()).toBe(true);
    scope.stop();
    scope.stop();
    expect(current()).toBe(false);
    owner.invalidate();
    expect(owner.start('list')()).toBe(false);
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
  });

  test('scope-free callers retain independent request keys and manual invalidation without Vue warnings', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const owner = usePageRequestScope();
    const first = owner.start('list');
    const material = owner.start('materials');
    const latest = owner.start('list');
    expect(first()).toBe(false);
    expect(material()).toBe(true);
    expect(latest()).toBe(true);
    owner.invalidate();
    expect(material()).toBe(false);
    expect(latest()).toBe(false);
    expect(owner.start('list')()).toBe(true);
    expect(warning).not.toHaveBeenCalled();
  });
});

describe('KeepAlive paginated reads', () => {
  test('leaving ends loading, hidden queries do not dispatch, and resuming loads current filters without reviving old results', async () => {
    const oldRead = deferred(),
      newRead = deferred();
    const loader = vi
      .fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(newRead.promise);
    const transform = vi.fn((response) => response);
    const page = keptAlive(() =>
      usePaginatedFetching(loader, {
        defaultParams: { status: 'draft' },
        pageSize: 25,
        successMessage: '已加载',
        transform,
      })
    );
    const state = page.state;
    expect(loader).not.toHaveBeenCalled();
    const first = state.fetchData();
    expect(state.loading.value).toBe(true);
    await page.leave();
    expect(state.loading.value).toBe(false);
    state.updateParams({ status: 'pending', page: 3, pageSize: 50 });
    expect(await state.refresh()).toBeNull();
    expect(await state.handlePageChange(4)).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(clearAllRequestCaches).not.toHaveBeenCalled();
    await page.resume();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenLastCalledWith({ status: 'pending', page: 4, pageSize: 50 });
    oldRead.resolve(result('old'));
    expect(await first).toBeNull();
    expect(state.data.value).toEqual([]);
    expect(state.loading.value).toBe(true);
    expect(state.lastUpdated.value).toBeNull();
    expect(transform).not.toHaveBeenCalled();
    expect(ElMessage.success).not.toHaveBeenCalled();
    newRead.resolve(result('current'));
    await flushPromises();
    expect(state.data.value).toEqual([{ id: 'current' }]);
    expect(state.loading.value).toBe(false);
    expect(state.pagination.total).toBe(1);
    expect(state.lastUpdated.value).toBeInstanceOf(Date);
    expect(transform).toHaveBeenCalledTimes(1);
    expect(ElMessage.success).toHaveBeenCalledTimes(1);
  });

  test.each(['inactive', 'reactivated'])(
    'late errors while %s cannot notify or end a resumed request',
    async (phase) => {
      const oldRead = deferred(),
        newRead = deferred();
      const loader = vi
        .fn()
        .mockReturnValueOnce(oldRead.promise)
        .mockReturnValueOnce(newRead.promise);
      const page = keptAlive(() => usePaginatedFetching(loader));
      const state = page.state;
      const first = state.fetchData();
      await page.leave();
      if (phase === 'reactivated') await page.resume();
      oldRead.reject(new Error('late API failure'));
      expect(await first).toBeNull();
      expect(state.error.value).toBeNull();
      expect(ElMessage.error).not.toHaveBeenCalled();
      expect(state.loading.value).toBe(phase === 'reactivated');
      if (phase === 'inactive') await page.resume();
      expect(loader).toHaveBeenCalledTimes(2);
      newRead.resolve(result('current'));
      await flushPromises();
      expect(state.data.value).toEqual([{ id: 'current' }]);
      expect(state.loading.value).toBe(false);
    }
  );

  test('a transform already running during departure cannot apply or report its late failure', async () => {
    const oldTransform = deferred();
    const loader = vi
      .fn()
      .mockResolvedValueOnce(result('old'))
      .mockResolvedValueOnce(result('current'));
    const transform = vi
      .fn((response) => response)
      .mockImplementationOnce(() => oldTransform.promise);
    const page = keptAlive(() => usePaginatedFetching(loader, { transform }));
    const first = page.state.fetchData();
    await flushPromises();
    expect(transform).toHaveBeenCalledTimes(1);
    await page.leave();
    expect(page.state.loading.value).toBe(false);
    await page.resume();
    await flushPromises();
    expect(page.state.data.value).toEqual([{ id: 'current' }]);
    oldTransform.reject(new Error('late transform failure'));
    expect(await first).toBeNull();
    expect(page.state.data.value).toEqual([{ id: 'current' }]);
    expect(page.state.error.value).toBeNull();
    expect(ElMessage.error).not.toHaveBeenCalled();
  });

  test('immediate loading runs once on first activation and once with current parameters on reactivation', async () => {
    const loader = vi.fn(async (query) => result(query.status));
    const page = keptAlive(() =>
      usePaginatedFetching(loader, {
        immediate: true,
        defaultParams: { status: 'initial' },
        pageSize: 25,
      })
    );
    await flushPromises();
    expect(loader).toHaveBeenCalledTimes(1);
    await page.leave();
    page.state.updateParams({ status: 'current', page: 5 });
    await page.resume();
    await flushPromises();
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenLastCalledWith({ status: 'current', page: 5, pageSize: 25 });
    expect(page.state.data.value).toEqual([{ id: 'current' }]);
  });
});

test('scope-free paginated fetching still accepts current requests and suppresses older failures without lifecycle warnings', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const oldRead = deferred(),
    newRead = deferred();
  const loader = vi.fn().mockReturnValueOnce(oldRead.promise).mockReturnValueOnce(newRead.promise);
  const state = usePaginatedFetching(loader);
  const oldRequest = state.fetchData({ keyword: 'old' });
  const newRequest = state.fetchData({ keyword: 'current' });
  oldRead.reject(new Error('old failure'));
  await oldRequest;
  expect(state.loading.value).toBe(true);
  expect(state.error.value).toBeNull();
  expect(ElMessage.error).not.toHaveBeenCalled();
  newRead.resolve(result('current'));
  await newRequest;
  expect(state.data.value).toEqual([{ id: 'current' }]);
  expect(state.loading.value).toBe(false);
  expect(warning).not.toHaveBeenCalled();
});
