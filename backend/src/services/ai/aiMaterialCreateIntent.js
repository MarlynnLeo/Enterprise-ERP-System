// This shortcut handles complete, direct commands only. Everything else keeps
// the normal model planner so extra business requirements are not discarded.
const COMMAND =
  /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我)\s*)*(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:(?:一|1)?(?:个|個|条|條|项|項)\s*)?(?:新)?(?:物料(?:主数据档案|主數據檔案|档案|檔案|主数据|主數據|编码|編碼)?|编码|編碼|料号|料號)(?=$|\s|[，,；;：:]|规格|規格|型号|型號|名称|名稱)/u;
const NON_COMMAND =
  /[?？“”"'「」『』]|不要|不需要|别|別|暂不|暫不|先不|不加|不建|不能|无法|無法|如果|假如|假设|假設|要是|除非|不存在.*才|可以吗|可以嗎|行吗|行嗎|能否|能不能|可不可以|是否|怎么|怎麼|如何|为什么|為什麼|示例|例子|回答|回复|回覆|错误|錯誤|原话|原話|提示|上次|曾经|曾經|说过|說過|只能/u;
const EXTRA_REQUIREMENT =
  /BOM|复制|複製|克隆|同步|同时|同時|另外|顺便|順便|然后|然後|并|並|删除|刪除|禁用|停用|更新|修改|调整|調整|税率|稅率|负责人|負責人|生产组|生產組|仓库|倉庫|库位|庫位|库存|庫存|价格|價格|备注|備註|颜色|顏色|采购|採購|供应商|供應商|检验|檢驗|批量|\b(?:price|cost(?:Price)?|safetyStock|stock|tax(?:Rate)?|warehouse|location|category(?:Id)?|supplier|color|remark|remarks|manager)\b|[、\n\r]/iu;
const FIELD =
  /(^|[\s，,；;])(?:物料名称|物料名稱|名称|名稱|品名|规格型号|規格型號|型号|型號|规格|規格|计量单位|計量單位|单位|單位|指定编码|指定編碼|物料编码|物料編碼|编码|編碼|参考物料|參考物料|参考编码|參考編碼|参考型号|參考型號|(?:materialName|name|specs|model|unitName|unit|referenceMaterialKeyword|referenceCode|referenceModel|code)(?=$|\s|[:：=]))\s*(?:是|为|為|[:：=])?\s*/giu;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*(?:\s+[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*)*$/u;

function isMaterialCreateCommand(prompt) {
  return typeof prompt === 'string' && !NON_COMMAND.test(prompt) && COMMAND.test(prompt.trim());
}

function parseMaterialCreateIntent(prompt) {
  if (!isMaterialCreateCommand(prompt) || EXTRA_REQUIREMENT.test(prompt)) return null;
  const command = prompt.trim().match(COMMAND)[0];
  const body = prompt
    .trim()
    .slice(command.length)
    .replace(/^[\s，,；;：:]+/u, '')
    .replace(/[。.!！]+$/u, '')
    .trim();
  const fields = [...body.matchAll(FIELD)];
  if (!fields.length || fields[0].index !== 0) return null;
  const args = {};
  for (let index = 0; index < fields.length; index += 1) {
    const marker = fields[index];
    const label = marker[0]
      .replace(/^[\s，,；;]+/u, '')
      .replace(/\s*(?:是|为|為|[:：=])?\s*$/u, '');
    const field = /名称|名稱|品名|^(?:materialName|name)$/iu.test(label)
      ? 'name'
      : /单位|單位|^(?:unitName|unit)$/iu.test(label)
        ? 'unitName'
        : /参考|參考|^reference/iu.test(label)
          ? 'referenceMaterialKeyword'
          : /编码|編碼|^code$/iu.test(label)
            ? 'code'
            : 'specs';
    if (Object.hasOwn(args, field)) return null;
    const value = body
      .slice(marker.index + marker[0].length, fields[index + 1]?.index ?? body.length)
      .replace(/[\s，,；;]+$/u, '')
      .trim()
      .replace(/\s+/gu, ' ');
    if (!value || value.length > (field === 'name' ? 100 : field === 'code' ? 50 : 200))
      return null;
    if (['specs', 'referenceMaterialKeyword'].includes(field) && !MODEL.test(value)) return null;
    if (['specs', 'referenceMaterialKeyword'].includes(field)) {
      const parts = value.split(' ');
      if (
        parts.length > 2 ||
        (parts[1] &&
          (/[-/+*()（）]/u.test(parts[1]) ||
            /^(?:unit|name|specs|model|code|reference)/iu.test(parts[1])))
      )
        return null;
      if (field === 'specs' && !/\d/u.test(parts[0])) return null;
    }
    if (field === 'code' && !/^[A-Za-z0-9._/-]+$/u.test(value)) return null;
    if (['name', 'unitName'].includes(field) && !/^[\p{L}\p{N}_./()（）+-]+$/u.test(value))
      return null;
    args[field] = value;
  }
  return args.specs ? args : null;
}

module.exports = { parseMaterialCreateIntent, isMaterialCreateCommand };
