import xiguaSheet from '@/assets/pets/xigua-sheet.webp'
import hachiwareSheet from '@/assets/pets/hachiware-sheet.webp'
import jiyiSheet from '@/assets/pets/jiyi-sheet.webp'
import feibiSheet from '@/assets/pets/feibi-sheet.webp'

export const PET_STORAGE_KEY = 'mes_kopilot_pet_id'
export const PET_CHANGE_EVENT = 'mes-kopilot-pet-change'
export const DEFAULT_PET_ID = 'xigua'

export const PET_CATALOG = [
  {
    id: 'xigua',
    name: '西瓜 (美短起司猫)',
    shortName: '西瓜（起司猫）',
    badgeName: '西瓜喵 · AI',
    icon: '🐱',
    sheet: xiguaSheet,
    hoverGreeting: '喵呜~ 挥挥小爪子，今天需要查什么数据喵？',
    greetings: [
      '喵~ 戳我一下唤起智能制造助手！',
      '有什么 BOM 或工单问题尽管问本喵~',
      '我是您的桌面伴随起司猫“西瓜”🐾',
      '点击展开全域制造分析中枢 →'
    ]
  },
  {
    id: 'hachiware',
    name: '小八猫 (Hachiware)',
    shortName: '小八（Chiikawa）',
    badgeName: '小八 · AI',
    icon: '🐾',
    sheet: hachiwareSheet,
    hoverGreeting: '哇！有什么事情交给我小八一起解决吧！',
    greetings: [
      '点我一下！小八帮你查 BOM 与库存~',
      '哪怕是复杂的齐套计算也没问题哦！',
      '今天也要元气满满地排产呀 ✨',
      '点击召唤 MES 全域智能助手 →'
    ]
  },
  {
    id: 'jiyi',
    name: '吉伊 (Chiikawa)',
    shortName: '吉伊（Chiikawa）',
    badgeName: '吉伊 · AI',
    icon: '🌸',
    sheet: jiyiSheet,
    hoverGreeting: '咿呀~ 我会努力帮你查清每一笔工单的！',
    greetings: [
      '戳戳吉伊，马上打开智能助手面板~',
      '需要比对两版 BOM 差异吗？交给我吧！',
      '正在乖巧守候您的生产指令 🌸',
      '点击展开全域制造分析中枢 →'
    ]
  },
  {
    id: 'feibi',
    name: '菲比啾比 (Q版助手)',
    shortName: '菲比（Q版助手）',
    badgeName: '菲比 · AI',
    icon: '✨',
    sheet: feibiSheet,
    hoverGreeting: '向您致意！随时准备检索 ERP/MES 实时数据~',
    greetings: [
      '需要调阅 BOM、库存或财务凭证吗？',
      '点击我即可开启智能制造伴随工作台 ✨',
      '多级物料反查与齐套分析随时待命！',
      '点击展开全域制造分析中枢 →'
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

export function setStoredPetId(petId) {
  const target = getPetConfig(petId)
  try {
    window.localStorage?.setItem(PET_STORAGE_KEY, target.id)
    window.dispatchEvent(
      new CustomEvent(PET_CHANGE_EVENT, {
        detail: { petId: target.id }
      })
    )
  } catch {
    // 忽略受限环境
  }
  return target
}
