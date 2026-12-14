import { inCurrentScript, onLanguageChange, t } from './i18n.js'
import { bindDateWheel } from './date-picker.js'

export const BELGRADE = 'belgrade'
let selection
const listeners = new Set()

export function bindCrashFilters({ from, to, types, municipality, municipalities, hasBelgrade, firstDate, lastDate, onChange }) {
  const defaults = { from: firstDate, to: lastDate, types: types.map(input => input.value), municipality: '' }

  function display(filters) {
    from.value = filters.from
    to.value = filters.to
    types.forEach(input => { input.checked = filters.types.includes(input.value) })
    municipality.value = filters.municipality
    dateLabels.forEach(refresh => refresh())
  }

  function publish(filters) {
    selection = filters
    for (const listener of listeners) listener(filters)
  }

  function commit() {
    if (!from.validity.valid || !to.validity.valid || from.value > to.value) {
      onChange()
      return
    }
    publish({
      from: from.value,
      to: to.value,
      types: types.filter(input => input.checked).map(input => input.value),
      municipality: municipality.value,
    })
  }

  for (const input of [from, to]) {
    input.min = firstDate
    input.max = lastDate
  }
  const dateLabels = [bindDateWheel(from, to, 'From'), bindDateWheel(to, from, 'To')]
  if (hasBelgrade) {
    const option = new Option(t('Belgrade (all city municipalities)'), BELGRADE)
    option.dataset.i18n = 'Belgrade (all city municipalities)'
    municipality.add(option)
  }
  const options = municipalities.map((name, id) => {
    const option = new Option(inCurrentScript(name), id)
    municipality.add(option)
    return option
  })
  onLanguageChange(() => {
    options.forEach((option, id) => { option.textContent = inCurrentScript(municipalities[id]) })
  })
  display(selection ?? defaults)
  listeners.add(filters => {
    display(filters)
    onChange()
  })
  for (const input of [from, to, ...types, municipality]) input.addEventListener('change', commit)
  return { commit, reset: () => publish(defaults) }
}
