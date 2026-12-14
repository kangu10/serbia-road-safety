import { language, onLanguageChange, t } from './i18n.js'

const parts = ['Year', 'Month', 'Day']
const dialog = document.getElementById('date-picker')
const heading = document.getElementById('date-picker-heading')
const fields = [...dialog.querySelectorAll('.date-wheel')]
const pad = value => String(value).padStart(2, '0')
const parse = value => value.split('-').map(Number)
const iso = ([year, month, day]) => [year, pad(month), pad(day)].join('-')
const range = (start, end) => Array.from({ length: end - start + 1 }, (_, index) => start + index)
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
let current
let draft
let minimum
let maximum

function limits(index) {
  const [year, month] = draft
  if (index === 0) return [minimum[0], maximum[0]]
  if (index === 1) return [year === minimum[0] ? minimum[1] : 1, year === maximum[0] ? maximum[1] : 12]
  const first = year === minimum[0] && month === minimum[1]
  const last = year === maximum[0] && month === maximum[1]
  return [first ? minimum[2] : 1, last ? maximum[2] : new Date(Date.UTC(year, month, 0)).getUTCDate()]
}

function choose(index, value, scroll = true) {
  if (draft[index] !== value) {
    draft[index] = value
    for (let next = index + 1; next < parts.length; next += 1) {
      draft[next] = clamp(draft[next], ...limits(next))
      renderWheel(next)
    }
  }
  const field = fields[index]
  const active = field.querySelector('[data-value="' + value + '"]')
  field.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false')
  active.setAttribute('aria-selected', 'true')
  field.setAttribute('aria-activedescendant', active.id)
  if (scroll) field.scrollTop = active.offsetTop - field.querySelector('[data-value]').offsetTop
}

function renderWheel(index) {
  const field = fields[index]
  const [first, last] = limits(index)
  field.replaceChildren(...range(first, last).map(value => {
    const option = document.createElement('div')
    option.id = 'date-wheel-' + index + '-' + value
    option.role = 'option'
    option.dataset.value = value
    option.setAttribute('aria-selected', 'false')
    option.textContent = index === 0 ? value : pad(value)
    return option
  }))
  choose(index, draft[index])
}

const settleWheels = fields.map((field, index) => {
  let pending
  let pointer
  let suppressClick = false

  function nearestValue() {
    const options = field.children
    const position = clamp(Math.round(field.scrollTop / options[0].offsetHeight), 0, options.length - 1)
    return Number(options[position].dataset.value)
  }

  function settle() {
    clearTimeout(pending)
    if (!dialog.open || pointer?.dragging || !field.firstElementChild) return
    choose(index, nearestValue(), false)
  }
  field.addEventListener('scroll', () => {
    clearTimeout(pending)
    pending = setTimeout(settle, 90)
  })
  field.addEventListener('pointerdown', event => {
    suppressClick = false
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    pointer = { id: event.pointerId, y: event.clientY, top: field.scrollTop, dragging: false }
  })
  field.addEventListener('pointermove', event => {
    if (pointer?.id !== event.pointerId || !(event.buttons & 1)) return
    const distance = event.clientY - pointer.y
    if (!pointer.dragging) {
      if (Math.abs(distance) < 5) return
      pointer.dragging = suppressClick = true
      field.classList.add('dragging')
      field.setPointerCapture(event.pointerId)
    }
    field.scrollTop = pointer.top - distance
  })

  function finishDrag(event) {
    if (pointer?.id !== event.pointerId) return
    const { dragging } = pointer
    pointer = null
    if (!dragging) return
    clearTimeout(pending)
    const value = nearestValue()
    field.classList.remove('dragging')
    choose(index, value)
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    field.addEventListener(event, finishDrag)
  }
  field.addEventListener('click', event => {
    if (suppressClick) return
    const option = event.target.closest('[data-value]')
    if (!option) return
    clearTimeout(pending)
    choose(index, Number(option.dataset.value))
  })
  field.addEventListener('keydown', event => {
    const [first, last] = limits(index)
    const next = { ArrowUp: draft[index] - 1, ArrowDown: draft[index] + 1, Home: first, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    clearTimeout(pending)
    choose(index, clamp(next, first, last))
  })
  dialog.addEventListener('close', () => {
    clearTimeout(pending)
    pointer = null
    suppressClick = false
    field.classList.remove('dragging')
  })
  return settle
})

function openPicker(trigger, input, other, label) {
  current = { trigger, input }
  minimum = parse(label === 'To' ? other.value || input.min : input.min)
  maximum = parse(label === 'From' ? other.value || input.max : input.max)
  draft = parse(input.value || input.min)
  for (let index = 0; index < parts.length; index += 1) draft[index] = clamp(draft[index], ...limits(index))
  heading.textContent = t(label === 'From' ? 'Start date' : 'End date')
  const anchor = trigger.getBoundingClientRect()
  dialog.showModal()
  const gap = 8
  const width = dialog.offsetWidth
  const height = dialog.offsetHeight
  const below = anchor.bottom + gap
  const top = below + height <= window.innerHeight - gap ? below : anchor.top - height - gap
  dialog.style.left = clamp(anchor.left, gap, window.innerWidth - width - gap) + 'px'
  dialog.style.top = clamp(top, gap, window.innerHeight - height - gap) + 'px'
  parts.forEach((_, index) => renderWheel(index))
  fields[0].focus({ preventScroll: true })
}

dialog.addEventListener('click', event => {
  if (event.target !== dialog) return
  const bounds = dialog.getBoundingClientRect()
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close()
})
dialog.addEventListener('submit', event => {
  event.preventDefault()
  settleWheels.forEach(settle => settle())
  const { input } = current
  const value = iso(draft)
  dialog.close()
  if (input.value !== value) {
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
})
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') event.stopPropagation()
})
dialog.addEventListener('close', () => {
  current?.trigger.focus({ preventScroll: true })
  current = null
})
document.getElementById('date-picker-cancel').onclick = () => dialog.close()
window.addEventListener('hashchange', () => { if (dialog.open) dialog.close() })

export function bindDateWheel(input, other, label) {
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'date-trigger'
  trigger.setAttribute('aria-haspopup', 'dialog')
  trigger.setAttribute('aria-controls', dialog.id)
  trigger.onclick = () => openPicker(trigger, input, other, label)
  input.hidden = true
  input.after(trigger)
  function refresh() {
    const formatter = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, {
      day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC',
    })
    trigger.textContent = input.value ? formatter.format(new Date(input.value)) : '—'
    trigger.setAttribute('aria-label', t(label) + ' · ' + trigger.textContent)
  }
  onLanguageChange(refresh)
  return refresh
}
