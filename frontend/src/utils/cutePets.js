// Load sprite sheets (~140-220 KB each) on demand instead of statically bundling all 4 (726 KB) on shell boot.
const petSheetLoaders = {
  xigua: () => import('@/assets/pets/xigua-sheet.webp'),
  hachiware: () => import('@/assets/pets/hachiware-sheet.webp'),
  jiyi: () => import('@/assets/pets/jiyi-sheet.webp'),
  feibi: () => import('@/assets/pets/feibi-sheet.webp')
}

const resolvedPetSheets = new Map()
const pendingPetSheets = new Map()

export function getCachedPetSheet(petId) {
  return resolvedPetSheets.get(petId) || ''
}

export async function loadPetSheet(petId) {
  const id = petSheetLoaders[petId] ? petId : DEFAULT_PET_ID
  if (resolvedPetSheets.has(id)) return resolvedPetSheets.get(id)
  if (!pendingPetSheets.has(id)) {
    const task = petSheetLoaders[id]()
      .then((mod) => {
        const url = mod?.default || mod || ''
        if (url) resolvedPetSheets.set(id, url)
        return url
      })
      .finally(() => {
        pendingPetSheets.delete(id)
      })
    pendingPetSheets.set(id, task)
  }
  return pendingPetSheets.get(id)
}

export const PET_STORAGE_KEY = 'mes_kopilot_pet_id'
export const PET_MODE_STORAGE_KEY = 'mes_kopilot_display_mode'
export const PET_CHANGE_EVENT = 'mes-kopilot-pet-change'
export const KOPILOT_TOGGLE_EVENT = 'mes-kopilot-toggle'
export const DEFAULT_PET_ID = 'xigua'
export const DEFAULT_PET_MODE = 'capsule'

export const PET_CATALOG = [
  {
    id: 'xigua',
    name: '西瓜 (美短起司猫)',
    shortName: '西瓜（起司猫）',
    badgeName: '西瓜 · 助手',
    icon: '',
    hoverGreeting: '点击展开制造协同助手，可检索 BOM 与工单',
    greetings: [
      '点击唤起智能制造助手',
      '支持 BOM 比对与库存齐套核算',
      '桌面伴随助手已就绪',
      '点击展开制造协同侧栏'
    ]
  },
  {
    id: 'hachiware',
    name: '小八猫 (Hachiware)',
    shortName: '小八（Chiikawa）',
    badgeName: '小八 · 助手',
    icon: '',
    hoverGreeting: '点击查询 BOM、库存与排产齐套情况',
    greetings: [
      '点击查询 BOM 与实时库存',
      '支持排产缺料与齐套率计算',
      '随时协助核对生产进度',
      '点击展开制造协同侧栏'
    ]
  },
  {
    id: 'jiyi',
    name: '吉伊 (Chiikawa)',
    shortName: '吉伊（Chiikawa）',
    badgeName: '吉伊 · 助手',
    icon: '',
    hoverGreeting: '点击核对生产工单与质检记录',
    greetings: [
      '点击打开智能协同面板',
      '支持两版 BOM 结构差异对比',
      '等待您的生产与库存查询指令',
      '点击展开制造协同侧栏'
    ]
  },
  {
    id: 'feibi',
    name: '菲比啾比 (Q版助手)',
    shortName: '菲比（Q版助手）',
    badgeName: '菲比 · 助手',
    icon: '',
    hoverGreeting: '随时检索 ERP 与 MES 实时单据数据',
    greetings: [
      '支持调阅 BOM、库存与财务单据',
      '点击开启制造协同侧栏',
      '多级物料反查与齐套分析就绪',
      '点击展开制造协同侧栏'
    ]
  }
]

export function getPetConfig(petId) {
  return PET_CATALOG.find((item) => item.id === petId) || PET_CATALOG[0]
}

export function getStoredPetId() {
  try {
    const saved = window.localStorage?.getItem(PET_STORAGE_KEY)
    if (saved && PET_CATALOG.some((item) => item.id === saved)) {
      return saved
    }
  } catch {
    // 忽略无存储权限环境
  }
  return DEFAULT_PET_ID
}

export function getStoredPetMode() {
  try {
    const saved = window.localStorage?.getItem(PET_MODE_STORAGE_KEY)
    if (saved === 'pet' || saved === 'capsule') {
      return saved
    }
  } catch {
    // 忽略无存储权限环境
  }
  return DEFAULT_PET_MODE
}

export function setStoredPetMode(mode) {
  const nextMode = mode === 'pet' ? 'pet' : 'capsule'
  const petId = getStoredPetId()
  try {
    window.localStorage?.setItem(PET_MODE_STORAGE_KEY, nextMode)
    window.dispatchEvent(
      new CustomEvent(PET_CHANGE_EVENT, {
        detail: { petId, mode: nextMode }
      })
    )
  } catch {
    // 忽略受限环境
  }
  return nextMode
}

export function setStoredPetId(petId) {
  const target = getPetConfig(petId)
  try {
    window.localStorage?.setItem(PET_STORAGE_KEY, target.id)
    window.localStorage?.setItem(PET_MODE_STORAGE_KEY, 'pet')
    window.dispatchEvent(
      new CustomEvent(PET_CHANGE_EVENT, {
        detail: { petId: target.id, mode: 'pet' }
      })
    )
  } catch {
    // 忽略受限环境
  }
  return target
}
