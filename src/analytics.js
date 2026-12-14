import { asset, dayNumber, loadGzip, loadJSON } from './data.js'
import { BELGRADE, bindCrashFilters } from './crash-filters.js'
import { crashUnit, formatNumber, inCurrentScript, language, onLanguageChange, t } from './i18n.js'

const labels = ['Property damage only', 'Injury', 'Fatal']
const colors = ['damage', 'injury', 'fatal']
const DAY_MS = 86_400_000
const PAGE_SIZE = 24
const get = id => document.getElementById(id)
let compactNumber, shortDate, fullDate, monthDate, weekdays

function updateFormats() {
  const locale = language === 'en' ? 'en-GB' : language
  compactNumber = new Intl.NumberFormat(locale, { notation: 'compact' }).format
  shortDate = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  fullDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  monthDate = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
  weekdays = Array.from({ length: 7 }, (_, index) => weekday.format(Date.UTC(2024, 0, index + 1)))
}

function element(tag, className, content) {
  const node = document.createElement(tag)
  node.className = className
  if (content !== undefined) node.textContent = content
  return node
}

function createTimeline(start, end, epoch, group) {
  const buckets = []
  const days = []
  const weekdayByDay = []
  for (let day = start; day <= end; day += 1) {
    const date = new Date(epoch + day * DAY_MS)
    const weekDay = (date.getUTCDay() + 6) % 7
    let bucket = buckets.at(-1)
    if (!bucket || group === 'day'
      || (group === 'week' && weekDay === 0)
      || (group === 'month' && date.getUTCDate() === 1)
      || (group === 'year' && date.getUTCMonth() === 0 && date.getUTCDate() === 1)) {
      bucket = { start: date, end: date, count: 0 }
      buckets.push(bucket)
    }
    bucket.end = date
    days.push(bucket)
    weekdayByDay.push(weekDay)
  }
  return { buckets, days, weekdayByDay }
}

function summaryCards(counts) {
  const total = counts.reduce((sum, count) => sum + count, 0)
  return ['Matching crashes', ...labels].map((label, index) => {
    const card = element('div', 'total-card' + (index === 0 ? ' total-primary' : ''))
    const term = element('dt', '', t(label))
    if (index > 0) term.prepend(element('span', 'type-dot ' + colors[index - 1]))
    card.append(term, element('dd', '', formatNumber(index === 0 ? total : counts[index - 1])))
    return card
  })
}

function barRow(label, count, max, action) {
  const row = element('div', 'rank-row')
  const track = element('span', 'rank-track')
  const bar = element(action ? 'button' : 'span', 'rank-bar')
  if (action) {
    bar.type = 'button'
    bar.dataset.municipality = action.id
    bar.setAttribute('aria-pressed', String(action.selected))
    bar.setAttribute('aria-label', label + ' · ' + formatNumber(count) + ' ' + crashUnit(count))
    bar.onclick = action.select
  } else {
    track.setAttribute('aria-hidden', 'true')
  }
  bar.style.width = (max ? count / max * 100 : 0) + '%'
  track.append(bar)
  row.append(element('span', 'rank-label', label), track, element('span', 'rank-value', formatNumber(count)))
  return row
}

function timelinePages(buckets, group) {
  const pages = []
  for (const bucket of buckets) {
    const current = pages.at(-1)
    const newMonth = current && current[0].start.getUTCMonth() !== bucket.start.getUTCMonth()
    if (!current || (group === 'day' ? newMonth : current.length === PAGE_SIZE)) pages.push([])
    pages.at(-1).push(bucket)
  }
  return pages
}

function bucketLabel(bucket, group, short) {
  const { start, end } = bucket
  if (group === 'year') return String(start.getUTCFullYear())
  if (group === 'month') return monthDate.format(start)
  if (short) return shortDate.format(start)
  return fullDate.formatRange(start, end)
}

function bindDashboard(data, belgrade) {
  const belgradeIds = new Set(belgrade?.municipalities)
  const form = get('analytics-filters')
  const from = get('analytics-from')
  const to = get('analytics-to')
  const municipality = get('analytics-municipality')
  const period = get('analytics-period')
  const timeline = get('timeline')
  const scroll = get('timeline-scroll')
  const detail = get('timeline-detail')
  const tooltip = get('timeline-tooltip')
  const paging = get('timeline-paging')
  const earlier = get('timeline-prev')
  const later = get('timeline-next')
  const municipalityChart = get('municipality-chart')
  const more = get('municipality-more')
  const dateError = get('analytics-date-error')
  const types = [...form.querySelectorAll('[name="analytics-severity"]')]
  const epoch = Date.parse(data.firstDate)
  let timelinePage = 0
  let expanded = false
  let series
  let pages
  let group
  let ranking
  let pageLabel

  function hideTooltip() {
    tooltip.hidden = true
    detail.textContent = pageLabel
  }

  function showTooltip(bar) {
    const { left, top, width } = bar.getBoundingClientRect()
    tooltip.textContent = detail.textContent = bar.getAttribute('aria-label')
    tooltip.hidden = false
    tooltip.style.left = Math.max(8, Math.min(left + (width - tooltip.offsetWidth) / 2,
      document.documentElement.clientWidth - tooltip.offsetWidth - 8)) + 'px'
    tooltip.style.top = Math.max(8, top - tooltip.offsetHeight - 8) + 'px'
  }

  function renderTimeline() {
    const pageCount = pages.length
    timelinePage = Math.min(timelinePage, pageCount - 1)
    const visible = pages[timelinePage]
    const peak = Math.max(...series.map(bucket => bucket.count))
    const increment = 10 ** Math.floor(Math.log10(Math.max(1, peak)) - .6)
    const max = Math.max(4, Math.ceil(peak / (4 * increment)) * 4 * increment)
    const axis = element('div', 'timeline-axis')
    axis.setAttribute('aria-hidden', 'true')
    axis.append(...[max, max * .75, max / 2, max * .25, 0].map(value => element('span', '', compactNumber(value))))
    const bars = element('div', 'timeline-bars')
    bars.style.setProperty('--bars', visible.length)
    bars.style.setProperty('--bar-min', group === 'day' ? '23px' : group === 'year' ? '25px' : '43px')
    pageLabel = group === 'day' ? monthDate.format(visible[0].start) : pageCount > 1
      ? bucketLabel(visible[0], group, false) + ' ' + t('to') + ' ' + bucketLabel(visible.at(-1), group, false)
      : t('Hover or focus a bar for its crash count.')
    hideTooltip()
    visible.forEach((bucket, index) => {
      const cell = element('div', 'timeline-cell')
      if (bucket.count > 0) {
        const bar = element('button', 'timeline-bar')
        bar.type = 'button'
        bar.setAttribute('aria-label', bucketLabel(bucket, group, false) + ' · ' + formatNumber(bucket.count) + ' ' + crashUnit(bucket.count))
        bar.tabIndex = -1
        bar.style.setProperty('--height', bucket.count / max * 100 + '%')
        bar.onpointerenter = event => { if (event.pointerType !== 'touch') showTooltip(bar) }
        bar.onpointerleave = () => { if (!bar.matches(':focus-visible')) hideTooltip() }
        bar.onfocus = () => showTooltip(bar)
        bar.onblur = hideTooltip
        bar.onclick = () => showTooltip(bar)
        cell.append(bar)
      }
      const tick = element('span', 'timeline-tick', group === 'day' ? bucket.start.getUTCDate() : bucketLabel(bucket, group, true))
      tick.setAttribute('aria-hidden', 'true')
      if (group === 'year' && index % 2) tick.classList.add('alternate-tick')
      cell.append(tick)
      bars.append(cell)
    })
    const buttons = [...bars.querySelectorAll('button')]
    if (buttons.length) buttons[0].tabIndex = 0
    bars.onfocusin = event => {
      const previous = bars.querySelector('[tabindex="0"]')
      if (previous) previous.tabIndex = -1
      event.target.tabIndex = 0
    }
    bars.onkeydown = event => {
      const index = buttons.indexOf(event.target)
      const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 }[event.key]
      if (target === undefined) return
      event.preventDefault()
      buttons[target]?.focus()
    }
    timeline.replaceChildren(axis, bars)
    scroll.scrollLeft = 0
    paging.hidden = pageCount <= 1
    earlier.disabled = timelinePage === 0
    later.disabled = timelinePage >= pageCount - 1
  }

  function renderRanking() {
    const shown = expanded ? ranking : ranking.slice(0, 8)
    municipalityChart.replaceChildren(...shown.map(({ name, id, count }) => {
      const selected = municipality.value === String(id)
      return barRow(inCurrentScript(name), count, ranking[0].count, {
        id, selected,
        select() {
          municipality.value = selected ? '' : String(id)
          sharedFilters.commit()
          municipalityChart.querySelector('[data-municipality="' + id + '"]')?.focus({ preventScroll: true })
        },
      })
    }))
    if (!shown.length) municipalityChart.append(element('p', 'chart-empty', t('No crashes match the date and severity filters.')))
    more.hidden = ranking.length <= 8
    more.setAttribute('aria-expanded', String(expanded))
    more.textContent = t(expanded ? 'Show top 8' : 'Show all municipalities')
  }

  function update({ resetPage = true } = {}) {
    const start = dayNumber(from.value, data.firstDate)
    const end = dayNumber(to.value, data.firstDate)
    dateError.hidden = from.validity.valid && to.validity.valid && start <= end
    get('analytics-results').hidden = !dateError.hidden
    if (!dateError.hidden) return

    const length = end - start + 1
    group = period.value
    if (group === 'auto') group = length <= 31 ? 'day' : length <= 112 ? 'week' : length <= 730 ? 'month' : 'year'
    const { buckets, days, weekdayByDay } = createTimeline(start, end, epoch, group)
    const totals = [0, 0, 0]
    const weekdayCounts = Array(7).fill(0)
    const municipalityCounts = Array(data.municipalities.length).fill(0)
    const checked = types.map(type => Number(type.checked))
    const isBelgrade = municipality.value === BELGRADE
    const selected = isBelgrade ? belgradeIds : municipality.value === '' ? null : new Set([Number(municipality.value)])
    for (const [day, id, damage, injury, fatal] of data.rows) {
      if (day < start) continue
      if (day > end) break
      const count = damage * checked[0] + injury * checked[1] + fatal * checked[2]
      municipalityCounts[id] += count
      if (selected && !selected.has(id)) continue
      totals[0] += damage * checked[0]
      totals[1] += injury * checked[1]
      totals[2] += fatal * checked[2]
      days[day - start].count += count
      weekdayCounts[weekdayByDay[day - start]] += count
    }
    series = buckets
    pages = timelinePages(buckets, group)
    if (resetPage) timelinePage = 0
    ranking = municipalityCounts.map((count, id) => ({ name: data.municipalities[id], count, id }))
      .filter(item => item.count > 0 && (!isBelgrade || belgradeIds.has(item.id)))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'sr-Latn'))

    get('analytics-totals').replaceChildren(...summaryCards(totals))
    get('weekday-chart').replaceChildren(...weekdays.map((day, index) =>
      barRow(day, weekdayCounts[index], Math.max(...weekdayCounts))))
    renderTimeline()
    renderRanking()
  }

  const sharedFilters = bindCrashFilters({
    from, to, types, municipality, municipalities: data.municipalities,
    hasBelgrade: belgradeIds.size > 0,
    firstDate: data.firstDate, lastDate: data.lastDate, onChange: update,
  })
  form.onsubmit = event => event.preventDefault()
  form.onreset = event => {
    event.preventDefault()
    period.value = 'auto'
    expanded = false
    sharedFilters.reset()
  }
  get('analytics-page').addEventListener('scroll', hideTooltip, { capture: true })
  window.addEventListener('resize', hideTooltip)
  window.addEventListener('hashchange', hideTooltip)
  period.onchange = update
  earlier.onclick = () => { timelinePage -= 1; renderTimeline() }
  later.onclick = () => { timelinePage += 1; renderTimeline() }
  more.onclick = () => { expanded = !expanded; renderRanking() }
  onLanguageChange(() => { updateFormats(); update({ resetPage: false }) })
  updateFormats()
  update()
}

export async function startAnalytics() {
  const status = get('analytics-status')
  try {
    const [data, catalog] = await Promise.all([
      loadGzip(asset('data/analytics.json.gz')).then(response => response.json()),
      loadJSON(asset('data/catalog.json')),
    ])
    bindDashboard(data, catalog.belgrade)
    status.hidden = true
    get('analytics-dashboard').hidden = false
  } catch (error) {
    status.dataset.i18n = 'Crash statistics could not be loaded. Reload the page to try again.'
    status.textContent = t(status.dataset.i18n)
    console.error(error)
  }
}
