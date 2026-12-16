import { inCurrentScript, onLanguageChange, t } from './i18n.js'
import { bindDateWheel } from './date-picker.js'

export const BELGRADE = 'belgrade'
export const viewQuery = new URLSearchParams(location.search)
let selection
const listeners = new Set()

export function viewOption(select, parameter) {
  const value = viewQuery.get(parameter)
  return [...select.options].find(option => option.value === value && !option.disabled)?.value
}

export function filterLinkParams(municipalities) {
  const { from, to, types, municipality, weather, participant } = selection
  const params = new URLSearchParams({ from, to, severity: types.join(',') })
  if (municipality) params.set('municipality', municipality === BELGRADE ? BELGRADE : municipalities[Number(municipality)])
  if (weather !== '0') params.set('weather', weather)
  if (participant !== '0') params.set('participant', participant)
  return params
}

export function bindCrashFilters({
  from, to, types, municipality, municipalities, weather, hasWeather, participant, participantTypes = [],
  hasBelgrade, firstDate, lastDate, onChange,
}) {
  const allTypes = types.map(input => input.value)
  weather.disabled = !hasWeather
  participant.disabled = !participantTypes.length
  for (const [value, label] of participantTypes) {
    const option = new Option(t(label), value)
    option.dataset.i18n = label
    participant.add(option)
  }

  function display(filters) {
    from.value = filters.from
    to.value = filters.to
    types.forEach(input => { input.checked = filters.types.includes(input.value) })
    municipality.value = filters.municipality
    weather.value = hasWeather ? filters.weather : '0'
    participant.value = participant.disabled ? '0' : filters.participant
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
      weather: weather.value,
      participant: participant.value,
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
  if (!selection) {
    // Date inputs reject invalid calendar dates when a value is assigned.
    from.value = viewQuery.get('from') ?? ''
    to.value = viewQuery.get('to') ?? ''
    const start = from.value >= firstDate && from.value <= lastDate ? from.value : firstDate
    const end = to.value >= firstDate && to.value <= lastDate ? to.value : lastDate
    const severity = viewQuery.get('severity')
    const selectedTypes = severity === '' ? [] : severity?.split(',')
    const place = viewQuery.get('municipality')
    const id = municipalities.indexOf(place)
    selection = {
      from: start <= end ? start : firstDate,
      to: start <= end ? end : lastDate,
      types: selectedTypes?.every(type => allTypes.includes(type))
        ? allTypes.filter(type => selectedTypes.includes(type)) : allTypes,
      municipality: place === BELGRADE && hasBelgrade ? BELGRADE : id === -1 ? '' : String(id),
      weather: hasWeather ? viewOption(weather, 'weather') ?? '0' : '0',
      participant: participant.disabled ? '0' : viewOption(participant, 'participant') ?? '0',
    }
  }
  display(selection)
  listeners.add(filters => {
    display(filters)
    onChange()
  })
  for (const input of [from, to, ...types, municipality, weather, participant]) input.addEventListener('change', commit)
  return commit
}
