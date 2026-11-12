function buildBomDependencyReview(sourceBomId, issues = []) {
  if (!Array.isArray(issues) || !issues.length) return null;
  const materials = [
    ...new Map(
      issues.map((issue) => [
        issue.materialId,
        {
          materialId: issue.materialId,
          materialCode: issue.materialCode,
          materialName: issue.materialName,
        },
      ])
    ).values(),
  ];
  const labels = materials.map((row) => `${row.materialCode} · ${row.materialName}`).join('、');
  return {
    type: 'inherited_inactive_materials',
    sourceBomId,
    requiresResolutionBeforeApproval: true,
    materials,
    affectedDetails: issues.map((issue) => ({ ...issue })),
    message: `参考BOM含历史停用子件【${labels}】，本次原样保留到待审核草稿。审核前须维护或替换这些子件；其主档停用状态保持原样。`,
  };
}

module.exports = { buildBomDependencyReview };
