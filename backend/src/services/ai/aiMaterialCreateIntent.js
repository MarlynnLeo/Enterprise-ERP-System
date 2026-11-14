// These parsers describe user-supplied fields for the model planner. They never
// grant permission to bypass the model or execute a business write.
const {
  normalizeMaterialType,
  getMaterialCreationToolChoices,
} = require('./AIMaterialCreationPolicy');
const COMMAND =
  /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我)\s*)*(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:(?:一|1)?(?:个|個|条|條|项|項)\s*)?(?:新)?(?:(?:采购|採購|外购|外購|自制|自製|自产|自產|外协|外協|委外)(?:的)?\s*)?(?:物料(?:(?:的)?(?:主数据档案|主數據檔案|档案|檔案|主数据|主數據|编码|編碼))?|(?:零部件|零件|部件|组件|組件|子物料|子件|原材料|原料|半成品|产成品|產成品|成品|产品|產品|包装物|包裝物|包装材料|包裝材料|采购件|採購件|外购件|外購件|自制件|自製件|外协件|外協件|委外件)(?:(?:的)?(?:物料档案|物料檔案|档案|檔案|编码|編碼|料号|料號))?|编码|編碼|料号|料號)(?=$|\s|[，,；;：:]|规格|規格|型号|型號|名称|名稱|[A-Za-z])/u;
const MULTI_COMMAND =
  /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我)\s*)*(?:(?:分别|分別|批量)\s*(?:(?:帮我|幫我|请|請)\s*)?(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:[一二两兩三四五六七八九十百千万\d]+\s*(?:个|個|条|條|项|項|种|種)\s*)?|(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:[二两兩三四五六七八九十百千万][一二两兩三四五六七八九十百千万]*|[2-9]\d*|1\d+)\s*(?:个|個|条|條|项|項|种|種)\s*)(?:新)?(?:(?:采购|採購|外购|外購|自制|自製|自产|自產|外协|外協|委外)(?:的)?\s*)?(?:物料(?:(?:的)?(?:档案|檔案|主数据|主數據|编码|編碼))?|(?:零部件|零件|部件|组件|組件|子物料|子件|原材料|原料|半成品|产成品|產成品|成品|产品|產品|包装物|包裝物|包装材料|包裝材料|采购件|採購件|外购件|外購件|自制件|自製件|外协件|外協件|委外件)(?:(?:的)?(?:物料档案|物料檔案|档案|檔案|编码|編碼|料号|料號))?|编码|編碼|料号|料號)(?=$|\s|[，,；;：:]|规格|規格|型号|型號|名称|名稱|[A-Za-z])/u;
const NON_COMMAND =
  /[?？“”"'「」『』]|不要|不需要|(?<!分)(?:别|別)|暂不|暫不|先不|不加|不建|不能|无法|無法|如果|假如|假设|假設|要是|除非|不存在.*才|可以吗|可以嗎|行吗|行嗎|能否|能不能|可不可以|是否|怎么|怎麼|如何|为什么|為什麼|示例|例子|回答|回复|回覆|错误|錯誤|原话|原話|提示|上次|曾经|曾經|说过|說過|只能/u;
const EXTRA_REQUIREMENT =
  /BOM|复制|複製|克隆|同步|同时|同時|另外|顺便|順便|然后|然後|并|並|删除|刪除|禁用|停用|更新|修改|调整|調整|税率|稅率|负责人|負責人|生产组|生產組|仓库|倉庫|库位|庫位|库存|庫存|价格|價格|备注|備註|颜色|顏色|采购|採購|供应商|供應商|检验|檢驗|批量|物料类型|物料類型|分类|分類|\b(?:materialType|categoryKeyword|price|cost(?:Price)?|safetyStock|stock|tax(?:Rate)?|warehouse|location|category(?:Id)?|supplier|color|remark|remarks|manager)\b|[、\n\r]/iu;
const FIELD =
  /(^|[\s，,；;])(?:物料名称|物料名稱|名称|名稱|品名|规格型号|規格型號|型号|型號|规格|規格|计量单位|計量單位|单位|單位|指定编码|指定編碼|物料编码|物料編碼|编码|編碼|参考物料|參考物料|参考编码|參考編碼|参考型号|參考型號|(?:materialName|name|specs|model|unitName|unit|referenceMaterialKeyword|referenceCode|referenceModel|code)(?=$|\s|[:：=]))\s*(?:是|为|為|[:：=])?\s*/giu;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*(?:\s+[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*)*$/u;
const SHORT_MODEL_COMMAND =
  /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我|再)\s*)*(?:再\s*)?(?:新增|添加|增加|创建|創建|建立|新建|加)\s*(?:(?:一|1)?(?:个|個|条|條|项|項)\s*)?([A-Za-z0-9][A-Za-z0-9._/+*()（）-]*(?:\s+[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*)*)[。!！]?$/u;

function normalizeCreationPrompt(prompt) {
  if (typeof prompt !== 'string') return prompt;
  // Rich-text input can preserve an encoded space. Decode horizontal spaces
  // only; quotes, punctuation and encoded line breaks retain their boundaries.
  return prompt.replace(/&(?:nbsp|#x([0-9a-f]{1,6})|#([0-9]{1,7}));/giu, (entity, hex, decimal) => {
    const point = hex ? Number.parseInt(hex, 16) : decimal ? Number(decimal) : 0xa0;
    return point === 0x09 ||
      point === 0x20 ||
      point === 0xa0 ||
      point === 0x1680 ||
      (point >= 0x2000 && point <= 0x200a) ||
      [0x202f, 0x205f, 0x3000, 0xfeff].includes(point)
      ? ' '
      : entity;
  });
}

function isSimpleCreationModel(value, field) {
  if (!MODEL.test(value)) return false;
  const parts = value.split(' ');
  return (
    parts.length <= 2 &&
    !(
      parts[1] &&
      (/[-/+*()（）]/u.test(parts[1]) ||
        /^(?:unit|name|specs|model|code|reference)/iu.test(parts[1]))
    ) &&
    !(field === 'specs' && !/\d/u.test(parts[0]) && parts.length > 1)
  );
}

function bareCreationModel(value) {
  const specs = value.replace(/^[\s，,；;：:]+|[\s，,；;]+$/gu, '').replace(/\s+/gu, ' ');
  return specs.length <= 200 &&
    /[A-Za-z]/u.test(specs) &&
    /\d/u.test(specs) &&
    isSimpleCreationModel(specs, 'specs')
    ? specs
    : null;
}

function parseShortModelCommand(prompt) {
  const specs = typeof prompt === 'string' && prompt.trim().match(SHORT_MODEL_COMMAND)?.[1];
  return specs && /[A-Za-z]/u.test(specs) && /\d/u.test(specs) && specs.length <= 200
    ? { specs: specs.replace(/\s+/gu, ' ') }
    : null;
}

function isMaterialCreateCommand(prompt) {
  prompt = normalizeCreationPrompt(prompt);
  return (
    typeof prompt === 'string' &&
    !NON_COMMAND.test(prompt) &&
    !isExistingBomAdditionRequest(prompt) &&
    (COMMAND.test(prompt.trim()) ||
      MULTI_COMMAND.test(prompt.trim()) ||
      Boolean(parseShortModelCommand(prompt)))
  );
}

function isExistingBomAdditionRequest(prompt) {
  if (typeof prompt !== 'string') return false;
  const value = currentMutationPredicate(
    prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ')
  );
  if (
    /(?:新|新增|生成|创建|建立|建档|建檔)[^，,。；;\n]{0,15}(?:编码|編碼|档案|檔案|料号|料號)|(?:新|规格|規格)(?:型号|型號)/u.test(
      value
    )
  )
    return false;
  return (
    /(?:向|往|在|给|給)[^，,。；;\n]{0,100}BOM[^，,。；;\n]{0,30}(?:添加|增加|新增|加|补充|補充)/iu.test(
      value
    ) ||
    /(?:添加|增加|新增|加|补充|補充)[^，,。；;\n]{0,100}(?:到|进|進|入|至)[^，,。；;\n]{0,40}BOM/iu.test(
      value
    )
  );
}

function parseMaterialCreateIntent(prompt) {
  prompt = normalizeCreationPrompt(prompt);
  if (!isMaterialCreateCommand(prompt) || EXTRA_REQUIREMENT.test(prompt)) return null;
  const short = parseShortModelCommand(prompt);
  if (short) return short;
  const command = prompt.trim().match(COMMAND)?.[0];
  if (!command) return null;
  const body = prompt
    .trim()
    .slice(command.length)
    .replace(/^[\s，,；;：:]+/u, '')
    .replace(/[。.!！]+$/u, '')
    .trim();
  const fields = [...body.matchAll(FIELD)];
  if (!fields.length) {
    const specs = bareCreationModel(body);
    // A bare model after "新增编码" is the requested specification, never an
    // assigned material code. Numeric codes and multi-model prose need planning.
    if (!specs) return null;
    const sourceType = getMaterialSourceIntent(prompt);
    return { specs, ...(sourceType ? { materialSourceType: sourceType } : {}) };
  }
  const args = {};
  if (fields[0].index !== 0) {
    const specs = bareCreationModel(body.slice(0, fields[0].index));
    if (!specs) return null;
    args.specs = specs;
  }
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
    if (['name', 'unitName'].includes(field) && isInheritedCreationValue(value)) continue;
    if (!value || value.length > (field === 'name' ? 100 : field === 'code' ? 50 : 200))
      return null;
    if (
      ['specs', 'referenceMaterialKeyword'].includes(field) &&
      !isSimpleCreationModel(value, field)
    )
      return null;
    if (field === 'code' && !/^[A-Za-z0-9._/-]+$/u.test(value)) return null;
    if (['name', 'unitName'].includes(field) && !/^[\p{L}\p{N}_./()（）+-]+$/u.test(value))
      return null;
    args[field] = value;
  }
  const sourceType = getMaterialSourceIntent(prompt);
  return args.specs ? { ...args, ...(sourceType ? { materialSourceType: sourceType } : {}) } : null;
}

function parseMaterialCloneIntent(prompt) {
  if (isStandaloneMaterialRequest(prompt)) return null;
  const material = parseMaterialCreateIntent(prompt);
  if (!material || material.unitName) return null;
  return {
    newSpecs: material.specs,
    ...(material.name ? { newName: material.name } : {}),
    ...(material.code ? { newCode: material.code } : {}),
    ...(material.referenceMaterialKeyword
      ? { sourceProductKeyword: material.referenceMaterialKeyword }
      : {}),
    ...(material.materialSourceType ? { materialSourceType: material.materialSourceType } : {}),
  };
}

const SOURCE_WORDS =
  /外购|外購|采购|採購|购入|購入|买入|買入|购买|購買|external|purchase|自制|自製|自产|自產|internal|make|委外加工|委托加工|委託加工|委外|外协|外協|outsourced|outsource/giu;
const SOURCE_ASSIGNMENT =
  /(?:物料来源|物料來源|来源类型|來源類型|materialSourceType|materialSource)\s*(?:就是|是|为|為|[:：=])?\s*[“「『"']?\s*$/iu;
const SOURCE_TARGET =
  /^(?:(?:这个|這個|这款|這款|这|這|该|該|它|新|目标|目標|待新增)(?:的)?\s*)?(?:成品|产品|產品|物料|型号|型號)?\s*(?:是|为|為|属于|屬於|来自|來自|我|是我)?\s*$/u;

function materialSourceType(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/^(?:外购|外購|采购|採購|购入|購入|买入|買入|购买|購買|external|purchase)$/u.test(text))
    return 'external';
  if (/^(?:自制|自製|自产|自產|internal|make)$/u.test(text)) return 'internal';
  if (/^(?:委外加工|委托加工|委託加工|委外|外协|外協|outsourced|outsource)$/u.test(text))
    return 'outsourced';
  return null;
}

function explicitMaterialSourceTypes(prompt) {
  const types = new Set();
  if (typeof prompt !== 'string') return types;
  for (const clause of prompt.split(/[，,。；;\n\r]/u)) {
    for (const match of clause.matchAll(SOURCE_WORDS)) {
      const before = clause.slice(0, match.index).trim();
      const after = clause.slice(match.index + match[0].length).trim();
      if (/(?:不是|并非|並非|不属于|不屬於|不要|不设为|不設為|不能|非)\s*$/u.test(before)) continue;
      if (/[A-Za-z0-9_]$/u.test(before) || /^[A-Za-z0-9_]/u.test(after)) continue;
      const assignment =
        SOURCE_ASSIGNMENT.test(before) && !/参考|參考|母件|sourceProduct/iu.test(before);
      const creation =
        /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我)\s*)*(?:(?:分别|分別|批量)\s*)?(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:(?:一|1)?(?:个|個|条|條|项|項)\s*)?(?:新)?$/u.test(
          before
        );
      const target =
        SOURCE_TARGET.test(before) ||
        /^(?:而是|是|属于|屬於|来源|來源)\s*(?:我)?\s*$/u.test(before);
      const sourceEnding =
        /^(?:[”」』"']?\s*)?(?:的|来的|來的|成品|产品|產品|物料|零件|零部件|原材料|原料|件)?\s*(?:的)?(?:[”」』"']?\s*)?(?:$|档案|檔案|编码|編碼|料号|料號|型号|型號|规格|規格|不用|不需要|无需|無需)/u.test(
          after
        );
      const creationModel =
        creation &&
        /^(?:的)?\s*(?:成品|产品|產品|物料|零件|零部件|原材料|原料|件)\s+[A-Za-z0-9][A-Za-z0-9._/+()-]*\d[A-Za-z0-9._/+()-]*(?:$|\s|[，,；;。])/u.test(
          after
        );
      if ((assignment || creation || target) && (sourceEnding || creationModel))
        types.add(materialSourceType(match[0]));
    }
  }
  return types;
}

function isMaterialSourceAnswer(prompt) {
  if (typeof prompt !== 'string') return false;
  const value = prompt
    .trim()
    .replace(BOM_NEGATION, ' ')
    .replace(/[。.!！]+$/u, '')
    .trim();
  if (
    !value ||
    /[?？]|查询|查詢|查看|参考|參考|母件|如果|假如|创建|創建|新增|删除|刪除/u.test(value)
  )
    return false;
  return value
    .split(/[，,；;\n\r]/u)
    .filter((clause) => clause.trim())
    .every(
      (clause) =>
        explicitMaterialSourceTypes(clause).size === 1 ||
        /^(?:(?:这(?:个)?|這(?:個)?|该|該|它)(?:产品|產品|成品|物料)?\s*)?(?:不是|并非|並非)\s*(?:外购|外購|采购|採購|自制|自製|自产|自產|外协|外協|委外)(?:的)?\s*$/u.test(
          clause.trim()
        )
    );
}

function getMaterialSourceIntent(prompt, history = []) {
  const current = explicitMaterialSourceTypes(prompt);
  if (current.size) return current.size === 1 ? [...current][0] : null;
  if (
    typeof prompt !== 'string' ||
    (!FOLLOWUP_MUTATION.test(prompt.trim()) &&
      !MATERIAL_PARAMETER.test(prompt.trim()) &&
      !isMaterialTypeAnswer(prompt))
  )
    return null;
  const previous = Array.isArray(history) && history.findLast((entry) => entry?.role === 'user');
  const inherited = explicitMaterialSourceTypes(previous?.content);
  return inherited.size === 1 ? [...inherited][0] : null;
}

function creationMaterialType(value) {
  if (typeof value !== 'string') return null;
  if (/半成品/u.test(value)) return 'semi_finished';
  if (/包装|包裝/u.test(value)) return 'packaging';
  if (/零部件|零件|部件|组件|組件|子物料|子件/u.test(value)) return 'component';
  if (/原材料|原料/u.test(value)) return 'raw_material';
  if (/产成品|產成品|成品|产品|產品/u.test(value)) return 'finished_goods';
  return normalizeMaterialType(value);
}

function explicitMaterialTypes(prompt) {
  const assigned = new Set();
  const commanded = new Set();
  if (typeof prompt !== 'string') return assigned;
  const kind =
    /半成品|产成品|產成品|成品|产品|產品|零部件|零件|部件|组件|組件|子物料|子件|原材料|原料|包装物|包裝物|包装材料|包裝材料|finished_goods|finished_product|semi_finished(?:_goods)?|raw_materials?|component|packaging|parts?/giu;
  for (const clause of prompt.split(/[，,。；;\n\r]/u)) {
    const marker = clause.match(
      /(?:物料类型|物料類型|类型|類型|materialType)\s*(?:就是|是|为|為|属于|屬於|[:：=])?\s*[“「『"']?\s*(.+)/iu
    );
    if (marker && !/参考|參考|参照|參照|母件/u.test(clause.slice(0, marker.index))) {
      const label = marker[1].match(kind)?.[0];
      if (label) assigned.add(creationMaterialType(label));
    }
    const command = clause.match(COMMAND)?.[0] || clause.match(MULTI_COMMAND)?.[0];
    if (command) {
      const label = command.match(kind)?.[0];
      if (label) commanded.add(creationMaterialType(label));
    } else {
      const target = clause.match(
        /(?:新增|添加|增加|创建|創建|建立|新建|建|加)\s*(?:(?:一|1)?(?:个|個|条|條|项|項)\s*)?(?:新的?|新)?(?:(?:采购|採購|外购|外購|自制|自製|自产|自產|外协|外協|委外)(?:的)?\s*)?(半成品|产成品|產成品|成品|产品|產品|零部件|零件|部件|组件|組件|子物料|子件|原材料|原料|包装物|包裝物|包装材料|包裝材料)/u
      );
      if (target) commanded.add(creationMaterialType(target[1]));
    }
    const answer = clause
      .trim()
      .match(
        /^(?:我\s*)?(?:(?:这个|這個|这款|這款|该|該|它|新的?|新|目标|目標)(?:物料|产品|產品|编码|編碼)?\s*)?(?:是|为|為|属于|屬於)\s*(半成品|产成品|產成品|成品|零部件|零件|部件|组件|組件|子物料|子件|原材料|原料|包装物|包裝物|包装材料|包裝材料)(?:的)?[。.!！]?$/u
      );
    if (answer) assigned.add(creationMaterialType(answer[1]));
  }
  return assigned.size ? assigned : commanded;
}

function isMaterialTypeAnswer(prompt) {
  if (
    typeof prompt !== 'string' ||
    /[?？]|查询|查詢|查看|如果|假如|之前|回答|回复|回覆/u.test(prompt)
  )
    return false;
  return (
    !/(?:新增|添加|创建|創建|建立|删除|刪除|替换|替換|修改)/u.test(prompt) &&
    explicitMaterialTypes(prompt).size === 1 &&
    /^(?:物料类型|物料類型|类型|類型|materialType|(?:我\s*)?(?:这个|這個|这款|這款|该|該|它|新|目标|目標)?(?:物料|产品|產品|编码|編碼)?\s*(?:是|为|為|属于|屬於))/iu.test(
      prompt.trim()
    )
  );
}

function getMaterialTypeIntent(prompt, history = []) {
  const current = explicitMaterialTypes(prompt);
  if (current.size) return current.size === 1 ? [...current][0] : null;
  if (
    typeof prompt !== 'string' ||
    (!FOLLOWUP_MUTATION.test(prompt.trim()) &&
      !MATERIAL_PARAMETER.test(prompt.trim()) &&
      !isMaterialSourceAnswer(prompt))
  )
    return null;
  const previous = Array.isArray(history) && history.findLast((entry) => entry?.role === 'user');
  const inherited = explicitMaterialTypes(previous?.content);
  return inherited.size === 1 ? [...inherited][0] : null;
}

function getMaterialCreationIntent(prompt, history = []) {
  return {
    bomAction: hasExplicitBomCreationRequest(prompt, history)
      ? 'copy'
      : isStandaloneMaterialRequest(prompt, history)
        ? 'archive'
        : 'auto',
    materialType: getMaterialTypeIntent(prompt, history),
    sourceType: getMaterialSourceIntent(prompt, history),
  };
}

function hasExplicitBomCreationRequest(prompt, history = []) {
  if (typeof prompt !== 'string') return false;
  if (isExistingBomAdditionRequest(prompt)) return false;
  const unquoted = prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ');
  const noBom = Boolean(unquoted.match(BOM_NEGATION));
  const value = currentMutationPredicate(unquoted.replace(BOM_NEGATION, ' '));
  if (
    /(?:线长|線長|单台用量|單台用量|用量|customQuantity)\s*(?:调整|調整|修改|改)?\s*(?:成|为|為|是|[:：=])?\s*\d/iu.test(
      value
    )
  )
    return true;
  if (
    /(?:创建|創建|新增|添加|增加|建立|生成|复制|複製|克隆|同步)[^，,。；;\n]{0,35}BOM|BOM[^，,。；;\n]{0,20}(?:创建|創建|建立|生成|复制|複製|克隆)|(?:编码|編碼|档案|檔案|型号|型號)\s*(?:和|与|與|及|、|并|並)\s*(?:完整)?\s*BOM/iu.test(
      value
    )
  )
    return true;
  // A current master-only correction can override history, but cannot erase a
  // positive engineering instruction elsewhere in the same request.
  if (noBom) return false;
  if (
    !FOLLOWUP_MUTATION.test(prompt.trim()) &&
    !MATERIAL_PARAMETER.test(prompt.trim()) &&
    !isMaterialSourceAnswer(prompt) &&
    !isMaterialTypeAnswer(prompt)
  )
    return false;
  const previous = Array.isArray(history) && history.findLast((entry) => entry?.role === 'user');
  return previous ? hasExplicitBomCreationRequest(previous.content) : false;
}

function isStandaloneMaterialRequest(prompt, history = []) {
  prompt = normalizeCreationPrompt(prompt);
  if (typeof prompt !== 'string') return false;
  if (hasExplicitBomCreationRequest(prompt, history)) return false;
  if (prompt.match(BOM_NEGATION)) return true;
  if (getMaterialSourceIntent(prompt, history) === 'external') return true;
  if (/BOM|里面|裡面|裏面/iu.test(prompt)) return false;
  const command = prompt.trim().match(COMMAND)?.[0] || prompt.trim().match(MULTI_COMMAND)?.[0];
  if (command && /零部件|零件|部件|组件|組件|子件|子物料|原材料|原料|包装|包裝/u.test(command))
    return true;
  if (['component', 'raw_material', 'packaging'].includes(getMaterialTypeIntent(prompt, history)))
    return true;
  return (
    !/BOM/iu.test(prompt) &&
    /(?:只|仅|僅)\s*(?:(?:要|需要|需|想要|想|帮我|幫我)\s*)?(?:(?:创建|創建|建立|生成|新增|添加|增加|新建|建|加)\s*)?(?:(?:一|1)?(?:个|個)?\s*)?(?:新的?|新)?(?:物料(?:档案|檔案|主档|主檔)?|主档|主檔|档案|檔案|建档|建檔|编码|編碼|料号|料號)/u.test(
      prompt
    )
  );
}

const MUTATION_ACTIONS = {
  clone_material_and_bom: /(?:新增|添加|增加|创建|創建|建立|新建|生成|建|加|克隆|复制|複製)/iu,
  create_material: /(?:新增|添加|增加|创建|創建|建立|新建|生成|建|加)/u,
  add_bom_material: /(?:加|添加|新增|增加|补充|補充)/u,
  replace_bom_material: /(?:替换|替換|更换|更換|(?:换|換)(?:成|为|為|回)|改(?:成|回))/u,
  delete_bom_material: /(?:删除|刪除|移除|删掉|刪掉|去掉)/u,
  update_bom_material_quantity:
    /(?:调整|調整|修改|更新|改成|改为|改為|设置|設置|(?:设|設)(?:为|為|成)|用量.*(?:改|调|調))/u,
  create_purchase_requisition:
    /(?:新增|添加|增加|创建|創建|建立|新建|生成|申请|申請|申购|申購|请购|請購)/u,
  delete_purchase_requisition: /(?:删除|刪除|作废|作廢|删掉|刪掉)/u,
};
const MATERIAL_SUBJECT =
  /物料|编码|編碼|料号|料號|型号|型號|产品|產品|半成品|产成品|產成品|成品|零部件|零件|部件|组件|組件|子件|子物料|原材料|原料|包装物|包裝物|主档|主檔|档案|檔案/u;
const ARCHIVE_SUBJECT = /编码|編碼|料号|料號|型号|型號|主档|主檔|档案|檔案|主数据|主數據/u;
const BOM_SUBJECT = /BOM|子件|子物料|零件|零部件|用量|里面|裡面|裏面/iu;
const PURCHASE_SUBJECT = /采购|採購|申购|申購|请购|請購|\bPR\d+\b/iu;
const PURCHASE_DOCUMENT =
  /(?:采购|採購)(?:申请|申請|订单|訂單|单|單|收料|合同)|请购|請購|申购|申購/iu;
const REQUISITION_SUBJECT = /(?:采购|採購)(?:申请|申請)|请购|請購|申购|申購|\bPR\d+\b/iu;
const PURCHASE_ANAPHORA =
  /(?:这个|這個|该|該|上述|刚才|剛才|查到的|查询到的|查詢到的)(?:单据|單據|单|單|草稿|申请|申請)/u;
const NON_MUTATION_CLAUSE =
  /^(?:(?:请你|請你|请|請|麻烦|麻煩|帮我|幫我|给我|給我|替我|先|再)\s*)*(?:查询|查詢|查|查看|看|检索|檢索|搜索|审计|審計|检查|檢查|核对|核對|核查|分析|解释|解釋|说明|說明|了解|告诉|告訴|(?:我)?(?:想|要|需要)(?:知道|了解|查看|查询|查詢|看)|之前|上次|原话|原話|回答|回复|回覆|示例|例子)|[?？]|(?:怎么|怎麼|如何|为什么|為什麼|什么|什麼|哪些|哪个|哪個|多少|有没有|有沒有|有无|有無|是否|能否|能不能|可不可以|可以吗|可以嗎|行吗|行嗎|如果|假如|假设|假設|要是)/u;
const NEGATED_MUTATION =
  /不要|不需要|无需|無需|(?<!分)(?:别|別)(?=(?:再|先)?(?:加|建|新增|创建|創建|克隆|复制|複製|删|刪|改|换|換|替换|替換|把|执行|執行))|暂不|暫不|先不|不能|无法|無法|不加|不建|不删|不刪|不换|不換|不改回|不复制|不複製|不克隆|不修改|不调整|不調整|不更新|不(?:设置|設置|(?:设|設)(?:为|為|成))|不生成|不创建|不創建/u;
const BOM_NEGATION =
  /(?:不要|不需要|不用|不必|无需|無需|不(?:创建|創建|建|复制|複製|克隆|生成))\s*(?:创建|創建|建立|生成|复制|複製|克隆|新增|添加|新建)?\s*(?:完整|整套)?\s*BOM|BOM\s*(?:先|暂时|暫時)?\s*(?:不要|不需要|不用|不必|无需|無需|不(?:创建|創建|建|复制|複製|克隆|生成))/giu;
const FOLLOWUP_MUTATION =
  /^(?:(?:继续|繼續)(?:处理|處理|执行|執行|创建|創建|生成|新增|建档|建檔)?|(?:(?:就|直接|现在|現在|还是|還是)\s*)?(?:按|按照)\s*(?:刚才|剛才|之前|前面|上面|刚刚|剛剛)(?:(?:的|说的|說的|那个|那個|这个|這個|方案|要求|内容|內容|指令)\s*){0,3}(?:创建|創建|生成|执行|執行|处理|處理|新增|添加|加|建档|建檔)?)(?:吧|即可|就行)?[。.!！]?$/u;
const MATERIAL_PARAMETER =
  /^(?:参考物料|參考物料|参考编码|參考編碼|参考型号|參考型號|参考|參考|母件|来源|來源|物料类型|物料類型|类型|類型|materialType|分类|分類|物料分类|物料分類|categoryKeyword|负责人|負責人|managerKeyword|新型号|新型號|规格型号|規格型號|型号|型號|规格|規格|编码|編碼|名称|名稱|单位|單位|线长|線長)(?:\s*(?:就是|就用|就选|就選|是|为|為|用|选|選|[:：=])\s*|\s+)[^?？，,。;；\n]+[。.!！]?$/u;
const BOM_PARAMETER =
  /^(?:产品型号|產品型號|产品编码|產品編碼|目标型号|目標型號|成品|参考型号|參考型號|参考|參考|新物料|子件|物料|单台用量|單台用量|用量|数量|數量)(?:\s*(?:就是|就用|就选|就選|是|为|為|用|选|選|[:：=])\s*|\s+)[^?？，,。;；\n]+[。.!！]?$/u;
const PURCHASE_PARAMETER =
  /^(?:物料|数量|數量|采购申请单号|採購申請單號|单号|單號|备注|備註)(?:\s*(?:就是|就用|就选|就選|是|为|為|用|选|選|[:：=])\s*|\s+)[^?？，,。;；\n]+[。.!！]?$/u;

function isMutationParameterFollowup(prompt, toolName) {
  const unquoted = prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ');
  if (NON_MUTATION_CLAUSE.test(unquoted)) return false;
  if (['clone_material_and_bom', 'create_material'].includes(toolName))
    return (
      MATERIAL_PARAMETER.test(prompt) ||
      isMaterialSourceAnswer(prompt) ||
      isMaterialTypeAnswer(prompt)
    );
  if (toolName.includes('purchase_requisition')) return PURCHASE_PARAMETER.test(prompt);
  return BOM_PARAMETER.test(prompt);
}

const COMPLETED_CREATION_QUALIFIER =
  /(?:(?:刚才|剛才|刚刚|剛剛|已经|已經|之前|先前|此前|前面|上面|上次|早先|早已|已)\s*)*(?:新增|添加|增加|创建|創建|建立|新建|建档|建檔|生成|克隆|复制|複製|建|加)\s*(?:(?:完成|好|完|过|過|了)\s*)*的/gu;
const COMPLETED_CREATION_STATEMENT =
  /(?:(?:刚才|剛才|刚刚|剛剛|已经|已經|之前|先前|此前|前面|上面|上次|早先|早已|已)\s*)+(?:新增|添加|增加|创建|創建|建立|新建|建档|建檔|生成|克隆|复制|複製|建|加)\s*(?:(?:完成|好|完|过|過|了)\s*)*/gu;

function currentMutationPredicate(value) {
  // Creation in "刚才新增的BOM" describes an existing object. Keep the
  // object and its outer action, such as replacement or another child addition.
  return value
    .replace(COMPLETED_CREATION_QUALIFIER, ' ')
    .replace(COMPLETED_CREATION_STATEMENT, ' ');
}

// Keep quoted examples and read requests out of the automatic write path. The
// model still plans complex commands; this check only establishes user intent.
function isExplicitMutationRequest(prompt, toolName, history = []) {
  prompt = normalizeCreationPrompt(prompt);
  if (typeof prompt !== 'string' || !prompt.trim()) return false;
  if (!Object.hasOwn(MUTATION_ACTIONS, toolName)) return false;
  // Quoted model identifiers are common in parameter answers. Check the
  // structured field response before stripping quoted text used to block
  // illustrative commands, and inherit only an explicitly authorized turn.
  if (Array.isArray(history) && isMutationParameterFollowup(prompt.trim(), toolName)) {
    const previousUser = history.findLast((entry) => entry?.role === 'user');
    if (previousUser && isExplicitMutationRequest(previousUser.content, toolName)) return true;
  }
  const value = currentMutationPredicate(
    prompt.trim().replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ')
  );
  if (
    ['clone_material_and_bom', 'create_material'].includes(toolName) &&
    isExistingBomAdditionRequest(value)
  )
    return false;
  if (
    ['clone_material_and_bom', 'create_material'].includes(toolName) &&
    parseShortModelCommand(value)
  )
    return true;
  if (toolName === 'clone_material_and_bom' && isStandaloneMaterialRequest(value, history))
    return false;
  if (toolName === 'add_bom_material' && isStandaloneMaterialRequest(value)) return false;
  const clauses = value.split(
    /[，,。；;\n]|(?:然后|然後|并且|並且|同时|同時|但是|但|不过|不過)|并(?=\s*(?:新增|添加|增加|创建|創建|生成|删除|刪除|修改|替换|替換|复制|複製))|后(?=\s*(?:按|根据|根據|再|创建|創建|生成|删除|刪除|修改|替换|替換))/u
  );
  let directive;
  for (let clause of clauses) {
    clause = clause.trim();
    if (toolName === 'create_material') clause = clause.replace(BOM_NEGATION, ' ');
    if (!clause || NON_MUTATION_CLAUSE.test(clause) || !MUTATION_ACTIONS[toolName].test(clause))
      continue;
    if (!toolName.includes('purchase_requisition') && PURCHASE_DOCUMENT.test(clause)) continue;
    const negativeContinuation =
      directive !== undefined &&
      NEGATED_MUTATION.test(clause) &&
      !MATERIAL_SUBJECT.test(clause) &&
      !BOM_SUBJECT.test(clause) &&
      !PURCHASE_SUBJECT.test(clause);
    const bomAddition = clause.match(/BOM.{0,20}?(?:添加|新增|增加|加)/iu);
    if (
      ['clone_material_and_bom', 'create_material'].includes(toolName) &&
      !negativeContinuation &&
      BOM_SUBJECT.test(clause) &&
      bomAddition &&
      !/(?:克隆|复制|複製)/u.test(clause) &&
      !isMaterialCreateCommand(value) &&
      !isMaterialCreateCommand(clause) &&
      (toolName === 'clone_material_and_bom' ||
        !ARCHIVE_SUBJECT.test(clause.slice(bomAddition.index + bomAddition[0].length)))
    )
      continue;
    if (
      toolName === 'clone_material_and_bom' &&
      !negativeContinuation &&
      !MATERIAL_SUBJECT.test(clause) &&
      !BOM_SUBJECT.test(clause) &&
      !/(?:克隆|复制|複製)\s*(?:[A-Z0-9]+[-/_][A-Z0-9._-]+|\d{6,})/iu.test(clause)
    )
      continue;
    if (toolName === 'create_material' && !negativeContinuation && !MATERIAL_SUBJECT.test(clause))
      continue;
    if (
      toolName === 'add_bom_material' &&
      MATERIAL_SUBJECT.test(clause) &&
      !BOM_SUBJECT.test(clause) &&
      /物料(?:编码|編碼|档案|檔案)?|编码|編碼|料号|料號|型号|型號/u.test(clause)
    )
      continue;
    if (toolName.startsWith('create_purchase_') || toolName.startsWith('delete_purchase_')) {
      const contextualRequisition =
        REQUISITION_SUBJECT.test(value) &&
        PURCHASE_ANAPHORA.test(clause) &&
        !MATERIAL_SUBJECT.test(clause) &&
        !BOM_SUBJECT.test(clause) &&
        !/销售|銷售|库存|庫存|生产|生產|检验|檢驗|采购订单|採購訂單/u.test(clause);
      if (!negativeContinuation && !REQUISITION_SUBJECT.test(clause) && !contextualRequisition)
        continue;
    } else if (
      toolName.endsWith('_bom_material') &&
      PURCHASE_SUBJECT.test(clause) &&
      !BOM_SUBJECT.test(clause)
    )
      continue;
    directive = !NEGATED_MUTATION.test(clause);
  }
  if (directive !== undefined) return directive;
  const followupValue = toolName === 'create_material' ? value.replace(BOM_NEGATION, ' ') : value;
  if (
    NON_MUTATION_CLAUSE.test(followupValue) ||
    NEGATED_MUTATION.test(followupValue) ||
    !Array.isArray(history)
  )
    return false;
  if (
    !FOLLOWUP_MUTATION.test(followupValue) &&
    !isMutationParameterFollowup(followupValue.trim(), toolName)
  )
    return false;
  // Only the latest user turn can carry a prior command into a short follow-up.
  // Assistant suggestions and an older request before a new query cannot grant
  // permission to write. Do not recursively authorize repeated "continue" turns.
  const previousUser = history.findLast((entry) => entry?.role === 'user');
  return previousUser ? isExplicitMutationRequest(previousUser.content, toolName) : false;
}

const CREATION_FIELD =
  /(?<![A-Za-z0-9_./+*()（）-])(?<label>物料类型|物料類型|类型|類型|物料分类|物料分類|分类名称|分類名稱|分类|分類|负责人|負責人|物料来源|物料來源|来源类型|來源類型|(?:参考|參考|参照|參照|来源|來源|母件)\s*(?:(?:物料|产品|產品|成品|母件)\s*)?(?:编码|編碼|规格型号|規格型號|型号|型號|规格|規格)?|物料名称|物料名稱|新名称|新名稱|名称|名稱|品名|新规格型号|新規格型號|新型号|新型號|规格型号|規格型號|型号|型號|规格|規格|计量单位|計量單位|单位|單位|安全库存|安全庫存|指定编码|指定編碼|新编码|新編碼|物料编码|物料編碼|编码|編碼|(?:materialType|categoryKeyword|managerKeyword|materialSourceType|materialSource|referenceMaterialKeyword|sourceProductKeyword|referenceCode|referenceModel|materialName|unitName|safetyStock|newSpecs|newName|newCode|name|specs|model|unit|code)(?=$|\s|[:：=]))\s*(?:就是|就用|就选|就選|是|为|為|用|[:：=])?\s*/giu;
const canonicalCreationValue = (value) =>
  typeof value === 'string'
    ? value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toUpperCase()
    : '';

function creationFieldName(label) {
  if (/^(?:负责人|負責人|managerKeyword)$/iu.test(label)) return 'managerKeyword';
  if (/^(?:物料类型|物料類型|类型|類型|materialType)$/iu.test(label)) return 'materialType';
  if (/^(?:物料分类|物料分類|分类名称|分類名稱|分类|分類|categoryKeyword)$/iu.test(label))
    return 'categoryKeyword';
  if (/^(?:来源类型|來源類型|materialSourceType)$/iu.test(label)) return 'materialSourceType';
  if (/^(?:物料来源|物料來源|materialSource)$/iu.test(label)) return 'materialSource';
  if (/参考|參考|参照|參照|来源|來源|母件|^reference|^sourceProductKeyword$/iu.test(label))
    return 'referenceMaterialKeyword';
  if (/名称|名稱|品名|^(?:materialName|name|newName)$/iu.test(label)) return 'name';
  if (/单位|單位|^(?:unitName|unit)$/iu.test(label)) return 'unitName';
  if (/安全库存|安全庫存|^safetyStock$/iu.test(label)) return 'safetyStock';
  if (/编码|編碼|^(?:code|newCode)$/iu.test(label)) return 'code';
  return 'specs';
}

function readCreationModels(raw) {
  const models = [];
  for (const part of raw.split(
    /[、，,；;\n\r]|(?:以及|还有|還有|和|与|與)(?=\s*[A-Za-z0-9])|\s+and\s+/iu
  )) {
    const value = part
      .trim()
      .replace(/^[“「『"']/u, '')
      .split(
        /[”」』"'。!！]|(?:并且|並且|同时|同時|然后|然後|另外)|(?:并|並|且|还要|還要|而且|要|需要|需|请|請)\s*(?=复制|複製|克隆|同步|建立|创建|創建|生成|删除|刪除|修改|调整|調整)|复制|複製|克隆|线长|線長|单台用量|單台用量|用量|税率|稅率|负责人|負責人|生产组|生產組|仓库|倉庫|库位|庫位|库存|庫存|价格|價格|备注|備註|颜色|顏色|采购|採購|供应商|供應商|检验|檢驗/iu
      )[0]
      .replace(/[.]+$/u, '')
      .replace(/\s+/gu, ' ')
      .trim();
    if (
      !/^[A-Za-z0-9][\p{L}\p{N}\s._/+*()（）°µμ²³%-]*$/u.test(value) ||
      (!/\d/u.test(value) && !(MODEL.test(value) && !/\s/u.test(value))) ||
      value.length > 200
    )
      break;
    models.push(value);
    // Keep Chinese lengths and suffixes intact. Stop at actual business prose
    // rather than overwriting a complete model with its ASCII prefix.
    if (
      part.includes(value) &&
      part.slice(part.indexOf(value) + value.length).replace(/^[”」』"'。.!！\s]+/u, '')
    )
      break;
  }
  return [...new Map(models.map((specs) => [canonicalCreationValue(specs), specs])).values()];
}

function readCreationField(raw, field) {
  const text = raw
    .trim()
    .replace(/^[“「『"']/u, '')
    .split(
      /[”」』"'，,。；;\n\r]|(?:并且|並且|同时|同時|然后|然後|另外)|(?:并|並|且|还要|還要)(?=\s*(?:复制|複製|克隆|建|新|删|刪|修|改|更))|复制|複製|克隆|线长|線長|单台用量|單台用量|用量/u
    )[0]
    .trim()
    .replace(/\s+/gu, ' ');
  if (field === 'referenceMaterialKeyword')
    return text.length <= 200 && /^[A-Za-z0-9][\p{L}\p{N}\s._/+*()（）°µμ²³%-]*$/u.test(text)
      ? text
      : null;
  if (field === 'materialSourceType') return materialSourceType(text);
  if (field === 'materialType') return creationMaterialType(text);
  if (field === 'categoryKeyword') return text && text.length <= 200 ? text : null;
  if (field === 'materialSource') return text && text.length <= 200 ? text : null;
  if (field === 'code') return text.length <= 50 && /^[A-Za-z0-9._/-]+$/u.test(text) ? text : null;
  if (field === 'safetyStock') {
    const value = text.match(/^(\d+(?:\.\d+)?)\s*(?:个|個|台|米|pcs)?$/iu)?.[1];
    return value !== undefined && Number(value) <= 99999999999 ? Number(value) : null;
  }
  return text && text.length <= (field === 'name' ? 100 : 200) ? text : null;
}

function isInheritedCreationValue(raw) {
  const value = String(raw || '').trim();
  // Quoted names remain literal even when the name is an inheritance verb.
  if (/^[“「『"']/u.test(value)) return false;
  const directive = value.replace(
    /^(?:(?:和|与|與|及|、|全部|所有|其它|其他|其余|其餘|的|物料|主数据|主數據|档案|檔案|名称|名稱|品名|属性|屬性|单位|單位|都|均|一并|一併|原物料|原来|原來|母件)\s*)+/u,
    ''
  );
  return /^(?:沿用|继承|繼承|采用|採用|使用|保留|复制|複製|保持|不变|不變)\s*(?:(?:参考|參考|来源|來源|原来|原來|原有|现有|現有|原|母件|物料|档案|檔案|主数据|主數據|属性|屬性|名称|名稱|品名|规格|規格|单位|單位|的|一致|相同|不变|不變|原样|原樣|全部|所有)\s*)*$/u.test(
    directive
  );
}

function isInheritedCreationClause(clause) {
  const field = clause
    .trim()
    .match(
      /^(?:物料名称|物料名稱|名称|名稱|品名|计量单位|計量單位|单位|單位|newName|name|unitName)\s*(?:[:：=]|是|为|為)?\s*([\s\S]*)$/iu
    );
  return Boolean(field && isInheritedCreationValue(field[1]));
}

function creationFieldMarkers(body) {
  const accepted = [];
  for (const marker of body.matchAll(CREATION_FIELD)) {
    const previous = accepted.at(-1);
    if (previous && creationFieldName(previous.groups.label) === 'name') {
      const value = body.slice(previous.index + previous[0].length, marker.index);
      if (!/[，,。；;\n\r]/u.test(value)) {
        const trimmed = value.trim();
        const closing = { '“': '”', '「': '」', '『': '』', '"': '"', "'": "'" }[trimmed[0]];
        const openQuote = closing && !trimmed.slice(1).includes(closing);
        const startsLiteral = !trimmed && !/(?:编码|編碼|[:：=])/u.test(marker[0]);
        if (openQuote || startsLiteral || (trimmed && !/[\s”」』"']$/u.test(value))) continue;
      }
    }
    accepted.push(marker);
  }
  return accepted;
}

function isCloneComponentClause(clause, nextClause = '') {
  const subject = clause.trim().replace(/^(?:(?:请|請|把|将|將|对|對)\s*)+/u, '');
  const ownQuantity = /(?:线长|線長|单台用量|單台用量|用量|customQuantity)/iu.test(subject);
  const hasQuantity =
    ownQuantity || /^\s*(?:线长|線長|单台用量|單台用量|用量|customQuantity)/iu.test(nextClause);
  return (
    /^(?:BOM\s*(?:(?:里|裡|中|内|內)(?:面)?(?:的)?\s*)?)?(?:子物料|子件)/iu.test(subject) ||
    (/^(?:零部件|零件|物料(?:的)?(?:编码|編碼|料号|料號)|编码|編碼|料号|料號)/u.test(subject) &&
      hasQuantity) ||
    (ownQuantity &&
      !COMMAND.test(subject) &&
      !/^(?:参考|參考|参照|參照|来源|來源|母件)|^(?:新|目标|目標|指定)?(?:物料)?(?:规格型号|規格型號|型号|型號|规格|規格|名称|名稱|编码|編碼|料号|料號)/u.test(
        subject
      )) ||
    /^(?:其余|其餘|其他|其它|剩余|剩餘)(?:的)?\s*(?:BOM|物料|子件|子物料|属性|屬性)[^。.!！\n]*(?:原样|原樣|沿用|保留|复制|複製|不变|不變|保持)/iu.test(
      subject
    )
  );
}

function cloneQuantityTarget(prompt, quantityMatch) {
  const clauses = prompt
    .slice(0, quantityMatch.index)
    .split(/[，,。；;\n\r]|然后|然後|并且|並且|同时|同時/u);
  let subject = clauses.at(-1).trim() || clauses.at(-2)?.trim() || '';
  if (
    !subject ||
    COMMAND.test(subject) ||
    /^(?:(?:请|請|帮我|幫我|先)\s*)*(?:查询|查詢|查看|核对|核對)/u.test(subject) ||
    /^(?:新|目标|目標|指定)(?:物料)?(?:编码|編碼|料号|料號)|^(?:参考|參考|参照|參照|来源|來源|母件)|^(?:新)?(?:规格型号|規格型號|型号|型號|规格|規格|名称|名稱)|^(?:BOM\s*)?版本/iu.test(
      subject
    )
  )
    return {};
  const explicitCode = subject.match(
    /(?:编码|編碼|料号|料號|customMaterialKeyword)\s*(?:就是|是|为|為|[:：=])?\s*([A-Za-z0-9][A-Za-z0-9._/-]{0,49})\s*(?:的)?$/iu
  )?.[1];
  subject = subject
    .replace(/^(?:(?:请|請|把|将|將|对|對)\s*)+/u, '')
    .replace(/^BOM\s*(?:(?:里|裡|中|内|內)(?:面)?(?:的)?\s*)?/iu, '')
    .replace(/^(?:子物料|子件|零部件|零件|物料)(?:的)?\s*/u, '')
    .replace(/^(?:编码|編碼|料号|料號)\s*(?:就是|是|为|為|[:：=])?\s*/u, '')
    .replace(/\s*的\s*$/u, '')
    .trim();
  if (explicitCode) return { code: explicitCode };
  if (/^[A-Za-z0-9][A-Za-z0-9._/-]{0,49}$/u.test(subject) && /\d/u.test(subject))
    return { code: subject };
  return subject && !/^(?:这个|這個|该|該|当前|當前|上述)?(?:BOM|子件|子物料|物料)$/iu.test(subject)
    ? { keyword: subject }
    : {};
}

function extractCreationFields(prompt) {
  prompt = normalizeCreationPrompt(prompt);
  const direct = parseMaterialCreateIntent(prompt);
  if (direct) return { targets: [direct], fields: {}, ambiguousFields: [] };
  const creationText = prompt
    .trim()
    .split(/[，,。；;\n\r]/u)
    .map((clause, index, clauses) =>
      isInheritedCreationClause(clause) ||
      isCloneComponentClause(clause, clauses[index + 1]) ||
      /^(?:只|仅|僅)\s*(?:(?:要|需要|需)\s*)?(?:(?:创建|創建|建立|新增|添加|增加|新建|建)\s*)?(?:物料(?:档案|檔案|主档|主檔|主数据|主數據)?|主档|主檔|档案|檔案|建档|建檔|编码|編碼|料号|料號)(?:即可|就行)?$/u.test(
        clause.trim()
      ) ||
      /^(?:(?:请|請|帮我|幫我|先)\s*)*(?:查(?:询|詢|看)?|检索|檢索|搜索|查看|核对|核對|审计|審計|检查|檢查)/u.test(
        clause.trim()
      )
        ? ''
        : clause
    )
    .join('，');
  const prefix = creationText.match(COMMAND)?.[0] || creationText.match(MULTI_COMMAND)?.[0];
  const body = prefix ? creationText.slice(prefix.length) : creationText;
  const markers = creationFieldMarkers(body);
  const targets = [];
  const fields = {};
  const ambiguousFields = new Set();
  let active = [];
  if (prefix && markers.length && markers[0].index > 0) {
    active = readCreationModels(
      body.slice(0, markers[0].index).replace(/^[\s，,；;：:]+/u, ' ')
    ).map((specs) => ({ specs }));
    targets.push(...active);
  }
  for (let index = 0; index < markers.length; index += 1) {
    const marker = markers[index];
    let field = creationFieldName(marker.groups.label);
    const raw = body
      .slice(marker.index + marker[0].length, markers[index + 1]?.index)
      .replace(BOM_NEGATION, ' ');
    if (
      field === 'referenceMaterialKeyword' &&
      /^(?:来源|來源)$/u.test(marker.groups.label.trim()) &&
      materialSourceType(readCreationField(raw, 'materialSource'))
    )
      field = 'materialSourceType';
    if (field === 'materialSourceType' && isInheritedCreationValue(raw)) continue;
    const clausePrefix = body
      .slice(0, marker.index)
      .split(/[，,。；;\n\r]/u)
      .at(-1)
      .trim();
    const explicitAssignment = /指定|[:：=]|(?:是|为|為|用)\s*$/u.test(marker[0]);
    if (
      field !== 'specs' &&
      /^(?:复制|複製|克隆|继承|繼承|沿用|保留|保存)/u.test(clausePrefix) &&
      !explicitAssignment &&
      !/^[\s“「『"']*[A-Za-z0-9]/u.test(raw)
    )
      continue;
    if (
      field === 'code' &&
      !explicitAssignment &&
      /^(?:复制|複製|克隆)(?:原|源|已有)?(?:的)?$/u.test(clausePrefix)
    )
      field = 'referenceMaterialKeyword';
    if (field === 'specs') {
      active = readCreationModels(raw).map((specs) => ({ ...fields, specs }));
      targets.push(...active);
    } else {
      const separately = /(?:分别|分別)\s*$/u.test(body.slice(0, marker.index));
      const values = raw
        .split(
          /(?:并且|並且|同时|同時|然后|然後|另外)|[并並](?=\s*(?:复制|複製|克隆|建|新|删|刪|修|改|更))|(?:BOM\s*)?(?:不要|不需要|无需|無需|不)?\s*(?:复制|複製|克隆|新增|添加|增加|新建|创建|創建|建立|生成)\s*(?:BOM)?|线长|線長|单台用量|單台用量|用量|customQuantity/iu
        )[0]
        .split(/[、，,；;\n\r]|(?:以及|和|与|與)(?=\s*[A-Za-z0-9])|\s+and\s+/iu)
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => readCreationField(value, field));
      if (!values.length || values.some((value) => value === null || value === undefined)) {
        // "生成编码" and "继承名称" describe an action, not an empty
        // user-specified field. Only explicit empty/malformed assignments block.
        if (values.length || explicitAssignment) ambiguousFields.add(field);
      } else if (active.length > 1 && values.length === active.length) {
        active.forEach((target, offset) => (target[field] = values[offset]));
      } else if (values.length === 1 && !(separately && active.length > 1)) {
        if (active.length) active.forEach((target) => (target[field] = values[0]));
        else fields[field] = values[0];
      } else {
        ambiguousFields.add(field);
      }
    }
  }
  if (!markers.length) {
    targets.push(
      ...readCreationModels(body.replace(/^[\s，,；;：:]+/u, '')).map((specs) => ({ specs }))
    );
  }
  if (!targets.length) {
    for (const match of creationText.matchAll(
      /(?:为|為)\s*([^，,。；;\n\r]{1,200}?)\s*(?:生成|新增|添加|增加|创建|創建|建立)\s*(?:新)?(?:物料)?(?:编码|編碼|料号|料號)/gu
    )) {
      targets.push(...readCreationModels(match[1]).map((specs) => ({ ...fields, specs })));
    }
  }
  const sourceTypes = explicitMaterialSourceTypes(prompt);
  if (sourceTypes.size > 1 && targets.length <= 1) ambiguousFields.add('materialSourceType');
  const sourceType = getMaterialSourceIntent(prompt);
  if (sourceType) {
    if (targets.length)
      targets.forEach((target) => {
        target.materialSourceType ??= sourceType;
      });
    else fields.materialSourceType ??= sourceType;
  }
  return { targets, fields, ambiguousFields: [...ambiguousFields] };
}

function creationRequestFields(prompt, history) {
  prompt = normalizeCreationPrompt(prompt);
  if (typeof prompt !== 'string') return { targets: [], fields: {}, ambiguousFields: [] };
  const authorized = ['clone_material_and_bom', 'create_material'].some((name) =>
    isExplicitMutationRequest(prompt, name, history)
  );
  if (!authorized) return { targets: [], fields: {}, ambiguousFields: [] };
  const current = extractCreationFields(prompt);
  const types = explicitMaterialTypes(prompt);
  if (types.size > 1) current.ambiguousFields.push('materialType');
  if (types.size === 1) {
    const materialType = [...types][0];
    if (current.targets.length)
      current.targets.forEach((target) => {
        target.materialType ??= materialType;
      });
    else current.fields.materialType ??= materialType;
  }
  if (
    !FOLLOWUP_MUTATION.test(prompt.trim()) &&
    !MATERIAL_PARAMETER.test(prompt.trim()) &&
    !isMaterialSourceAnswer(prompt) &&
    !isMaterialTypeAnswer(prompt)
  )
    return current;
  const previous = Array.isArray(history) && history.findLast((entry) => entry?.role === 'user');
  if (!previous) return current;
  const inherited = extractCreationFields(previous.content);
  const inheritedType = getMaterialTypeIntent(previous.content);
  if (inheritedType)
    inherited.targets.forEach((target) => {
      target.materialType ??= inheritedType;
    });
  return {
    targets: current.targets.length
      ? current.targets.map((target) => ({
          ...(inherited.targets.length === 1 ? inherited.targets[0] : {}),
          ...current.fields,
          ...target,
        }))
      : inherited.targets.map((target) => ({ ...target, ...current.fields })),
    fields: { ...inherited.fields, ...current.fields },
    ambiguousFields: [...inherited.ambiguousFields, ...current.ambiguousFields],
  };
}

function getMaterialCreationConstraints(prompt, history = []) {
  return creationRequestFields(prompt, history).targets;
}

function preserveMaterialCreationArguments(toolName, args, prompt, history = []) {
  prompt = normalizeCreationPrompt(prompt);
  if (
    !['clone_material_and_bom', 'create_material'].includes(toolName) ||
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    typeof prompt !== 'string'
  )
    return args;
  const { targets, fields, ambiguousFields } = creationRequestFields(prompt, history);
  if (ambiguousFields.length)
    throw Object.assign(
      new Error('原请求的新增字段无法逐项核实，未创建物料或BOM草稿，请明确各型号对应的字段'),
      {
        code: 'MATERIAL_REQUEST_MISMATCH',
        statusCode: 400,
      }
    );
  const clone = toolName === 'clone_material_and_bom';
  const specsField = clone ? 'newSpecs' : 'specs';
  const requested =
    targets.length === 1
      ? targets[0]
      : targets.find(
          (target) =>
            canonicalCreationValue(target.specs) === canonicalCreationValue(args[specsField])
        );
  if (targets.length > 1 && !requested)
    throw Object.assign(new Error('模型规划的新增型号与原请求不一致，未创建物料或BOM草稿'), {
      code: 'MATERIAL_REQUEST_MISMATCH',
      statusCode: 400,
    });
  const result = { ...args };
  const expected = requested || fields;
  if (requested) result[specsField] = requested.specs;
  for (const [field, key] of [
    ['code', clone ? 'newCode' : 'code'],
    ['name', clone ? 'newName' : 'name'],
    ['referenceMaterialKeyword', clone ? 'sourceProductKeyword' : 'referenceMaterialKeyword'],
    ['materialSourceType', 'materialSourceType'],
    ['materialSource', 'materialSource'],
    ['materialType', 'materialType'],
    ['categoryKeyword', 'categoryKeyword'],
    ['managerKeyword', 'managerKeyword'],
    ['unitName', 'unitName'],
    ['safetyStock', 'safetyStock'],
  ]) {
    if (Object.hasOwn(expected, field)) result[key] = expected[field];
    // A model cannot allocate a code. For clones the name is inherited unless
    // the user supplied a replacement. References still pass resolver checks.
    else if (
      [
        'code',
        'name',
        'unitName',
        'safetyStock',
        'materialSourceType',
        'materialSource',
        'materialType',
        'categoryKeyword',
        'managerKeyword',
      ].includes(field)
    )
      delete result[key];
  }
  if (clone) {
    const previous = Array.isArray(history) && history.findLast((entry) => entry?.role === 'user');
    const adjustmentPrompt =
      (FOLLOWUP_MUTATION.test(prompt.trim()) || MATERIAL_PARAMETER.test(prompt.trim())) && previous
        ? `${previous.content}\n${prompt}`
        : prompt;
    const quantityPattern =
      /(?:线长|線長|单台用量|單台用量|用量|customQuantity)\s*(?:调整|調整|修改|改)?\s*(?:成|为|為|是|[:：=])?\s*(\d+(?:\.\d+)?)/giu;
    const currentQuantities = [...prompt.matchAll(quantityPattern)];
    const quantityPrompt = currentQuantities.length ? prompt : adjustmentPrompt;
    const quantities = currentQuantities.length
      ? currentQuantities
      : [...adjustmentPrompt.matchAll(quantityPattern)];
    if (quantities.length === 1) {
      result.customQuantity = Number(quantities[0][1]);
      const target = cloneQuantityTarget(quantityPrompt, quantities[0]);
      const explicitWireLength = /^(?:线长|線長)/u.test(quantities[0][0]);
      if (target.code) result.customMaterialKeyword = target.code;
      else if (target.keyword) {
        // A semantic component request may be resolved by the model to a code.
        // Its existence and uniqueness are checked against the actual BOM.
        result.customMaterialKeyword =
          typeof result.customMaterialKeyword === 'string' && result.customMaterialKeyword.trim()
            ? result.customMaterialKeyword.trim()
            : target.keyword;
      } else {
        delete result.customMaterialKeyword;
        if (!explicitWireLength)
          throw Object.assign(new Error('定制子件与原请求无法对应，未创建物料或BOM草稿'), {
            code: 'MATERIAL_REQUEST_MISMATCH',
            statusCode: 400,
          });
      }
    } else if (quantities.length > 1) {
      throw Object.assign(
        new Error('存在多个定制用量，无法唯一核实本次克隆调整，请分别说明子件及用量'),
        {
          code: 'MATERIAL_REQUEST_MISMATCH',
          statusCode: 400,
        }
      );
    } else {
      delete result.customMaterialKeyword;
      delete result.customQuantity;
    }
  }
  return result;
}

module.exports = {
  normalizeCreationPrompt,
  parseMaterialCreateIntent,
  parseMaterialCloneIntent,
  isMaterialCreateCommand,
  isStandaloneMaterialRequest,
  getMaterialSourceIntent,
  getMaterialTypeIntent,
  getMaterialCreationIntent,
  getMaterialCreationToolChoices,
  hasExplicitBomCreationRequest,
  isExplicitMutationRequest,
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
};
