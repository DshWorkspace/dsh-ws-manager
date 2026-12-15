const prefix = 'workspace-order/'

/** 复用会话排序项的文案和图标，保留原生菜单及其他插件的勾选与回调。 */
export function workspaceOrderMenu({ items, selectedIds, onSelect, onClose }, orderBy, setOrderBy, t) {
  const choices = items.filter(item => item.id === 'manual' || item.id === 'updated')
  const last = choices.at(-1)
  return {
    items: items.flatMap(item => {
      if (item.id === 'order-by') return [{ ...item, text: t('sessionOrder') }]
      if (item !== last) return [item]
      return [item,
        { type: 'separator', id: prefix + 'separator' },
        { type: 'label', id: prefix + 'label', text: t('workspaceOrder') },
        ...choices.map(choice => ({ ...choice, id: prefix + choice.id })),
      ]
    }),
    selectedIds: [...selectedIds, prefix + orderBy],
    onSelect(id) {
      if (!id.startsWith(prefix)) return onSelect(id)
      setOrderBy(id.slice(prefix.length))
      onClose()
    },
  }
}
