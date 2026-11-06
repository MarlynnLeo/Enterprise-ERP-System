export function getWorkbenchRevision(record) {
  const value =
    record && Object.hasOwn(record, 'workbenchRevision')
      ? record.workbenchRevision
      : record?.workbench_revision;
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value.trim())
    ? value.trim().toLowerCase()
    : '';
}

export function requireWorkbenchRevision(record) {
  const revision = getWorkbenchRevision(record);
  if (!revision) {
    throw Object.assign(new Error('未能获取单据的最新版本，请重新读取后再编辑。'), {
      code: 'WORKBENCH_REVISION_UNAVAILABLE',
    });
  }
  return revision;
}
