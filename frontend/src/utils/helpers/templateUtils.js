/**
 * templateUtils.js
 * @description 模板处理工具函数集合
 * @date 2025-08-27
 * @version 2.0.0 - 纯数据库化，移除硬编码模板
 */

import { PREVIEW_DATA } from '../../constants/printConstants';
import { normalizePrintData } from '@/services/printService';
import { renderPrintTemplate } from '@/utils/cspSafePrintRenderer';

/**
 * 获取预览数据
 * @param {string} templateType 模板类型
 * @returns {object} 预览数据
 */
export function getPreviewData(templateType) {
  return PREVIEW_DATA[templateType] || {};
}

/**
 * 处理模板变量替换
 * @param {string} content 模板内容
 * @param {object} data 数据对象
 * @returns {string} 处理后的内容
 */
export function processTemplate(content, data) {
  return renderPrintTemplate(normalizePreviewTemplateSyntax(content), normalizePrintData(data || {}));
}

// 兼容早期编辑器插入的循环语法，弹窗预览与实时预览保持一致。
export function normalizePreviewTemplateSyntax(content) {
  return String(content || '')
    .replace(/{{#items}}/g, '{{#each items}}')
    .replace(/{{\/items}}/g, '{{/each}}')
    .replace(/{{#each\s*}}/g, '{{#each items}}')
    .replace(/{{\s*item\.([^{}]+?)\s*}}/g, '{{this.$1}}');
}

/**
 * 预览模板（使用示例数据填充变量）
 * @param {object} template 模板对象
 * @returns {string} 填充后的HTML内容
 */
export function previewTemplate(template) {
  if (!template || !template.content) {
    return '';
  }

  const previewData = getPreviewData(template.template_type ?? template.templateType);
  return processTemplate(template.content, previewData);
}
