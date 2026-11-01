import { settlementCurrency } from './settlementCurrency'

export const isActiveBaseCurrencyBank = account => Boolean(account?.id)
  && ![false, 0, '0', 'false'].includes(account.isActive ?? account.is_active)
  && settlementCurrency(account) === 'CNY'

export const baseCurrencyBankError = (accounts, id) =>
  accounts.some(account => String(account.id) === String(id) && isActiveBaseCurrencyBank(account))
    ? '' : '请选择可用的人民币银行账户'
