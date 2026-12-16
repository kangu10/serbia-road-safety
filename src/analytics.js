import { asset, dayNumber, loadGzip, loadJSON } from './data.js'
import { BELGRADE, bindCrashFilters, filterLinkParams, viewOption, viewQuery } from './crash-filters.js'
import { crashUnit, formatNumber, inCurrentScript, language, onLanguageChange, t } from './i18n.js'

const labels = ['Property damage only', 'Injury', 'Fatal']
const colors = ['damage', 'injury', 'fatal']
const DAY_MS = 86_400_000
const PAGE_SIZE = 24
const timelineBarMin = { day: '23px', week: '43px', month: '30px', year: '25px' }
const municipalityMetrics = {
  population: { field: 'population', scale: 100_000, unit: 'crashes per 100,000 residents' },
  area: { field: 'areaKm2', scale: 100, unit: 'crashes per 100 km²' },
  road: { field: 'roadKm', scale: 1, unit: 'crashes per km of road' },
}
const get = id => document.getElementById(id)
let compactNumber, rateNumber, smallRateNumber, shortDate, fullDate, monthDate, monthTick, weekdays

function updateFormats() {
  const locale = language === 'en' ? 'en-GB' : language
  compactNumber = new Intl.NumberFormat(locale, { notation: 'compact' }).format
  rateNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format
  smallRateNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format
  shortDate = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  fullDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  monthDate = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' })
  monthTick = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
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

function barRow(label, value, max, action) {
  const row = element('div', 'rank-row')
  const track = element('span', 'rank-track')
  const bar = element(action ? 'button' : 'span', 'rank-bar')
  if (action) {
    bar.type = 'button'
    bar.dataset.municipality = action.id
    bar.setAttribute('aria-pressed', String(action.selected))
    bar.setAttribute('aria-label', label + ' · ' + action.description)
    bar.title = action.description
    bar.onclick = action.select
  } else {
    track.setAttribute('aria-hidden', 'true')
  }
  bar.style.width = (max ? value / max * 100 : 0) + '%'
  track.append(bar)
  row.append(element('span', 'rank-label', label), track, element('span', 'rank-value', action?.display ?? formatNumber(value)))
  return row
}

function timelinePages(buckets, group) {
  const pages = []
  for (const bucket of buckets) {
    const current = pages.at(-1)
    const first = current?.[0].start
    const startsNewPage = group === 'day' ? first?.getUTCMonth() !== bucket.start.getUTCMonth()
      : group === 'month' ? first?.getUTCFullYear() !== bucket.start.getUTCFullYear()
      : current?.length === PAGE_SIZE
    if (!current || startsNewPage) pages.push([])
    pages.at(-1).push(bucket)
  }
  return pages
}

function bucketLabel(bucket, group, short) {
  const { start, end } = bucket
  if (group === 'year') return String(start.getUTCFullYear())
  if (group === 'month') return (short ? monthTick : monthDate).format(start)
  if (short) return shortDate.format(start)
  return fullDate.formatRange(start, end)
}

function bindDashboard(data, catalog, baselines) {
  const belgradeIds = new Set(catalog.belgrade?.municipalities)
  const municipalityBaselines = baselines?.municipalities ?? {}
  const form = get('analytics-filters')
  const from = get('analytics-from')
  const to = get('analytics-to')
  const municipality = get('analytics-municipality')
  const weather = get('analytics-weather')
  const participant = get('analytics-participant')
  const period = get('analytics-period')
  const timeline = get('timeline')
  const scroll = get('timeline-scroll')
  const detail = get('timeline-detail')
  const tooltip = get('timeline-tooltip')
  const paging = get('timeline-paging')
  const earlier = get('timeline-prev')
  const later = get('timeline-next')
  const municipalityChart = get('municipality-chart')
  const metricSelect = get('municipality-metric')
  const baselineNote = get('municipality-baseline')
  const roadBaselineNote = get('municipality-road-baseline')
  const unavailableNote = get('municipality-unavailable')
  for (const [mode, metric] of Object.entries(municipalityMetrics)) {
    metricSelect.querySelector(`[value="${mode}"]`).disabled =
      !data.municipalities.some(name => municipalityBaselines[name]?.[metric.field] > 0)
  }
  period.value = viewOption(period, 'group') ?? period.value
  metricSelect.value = viewOption(metricSelect, 'metric') ?? metricSelect.value
  const more = get('municipality-more')
  const dateError = get('analytics-date-error')
  const types = [...form.querySelectorAll('[name="analytics-severity"]')]
  const epoch = Date.parse(data.firstDate)
  const requestedPage = Number(viewQuery.get('timeline'))
  let timelinePage = Number.isSafeInteger(requestedPage) && requestedPage >= 0 ? requestedPage : 0
  let expanded = viewQuery.get('expanded') === '1'
  let series
  let pages
  let group
  let municipalityRows
  function hideTooltip() {
    tooltip.hidden = true
  }

  function showTooltip(bar) {
    const { left, top, width } = bar.getBoundingClientRect()
    tooltip.textContent = bar.getAttribute('aria-label')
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
    bars.style.setProperty('--bar-min', timelineBarMin[group])
    const first = visible[0].start
    const last = visible.at(-1).end
    if (group === 'day') detail.textContent = monthDate.format(first)
    else if (group === 'week') detail.textContent = fullDate.formatRange(first, last)
    else {
      const firstYear = first.getUTCFullYear()
      const lastYear = last.getUTCFullYear()
      detail.textContent = firstYear === lastYear ? String(firstYear) : `${firstYear}–${lastYear}`
    }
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
    const metric = municipalityMetrics[metricSelect.value]
    const isRoadMetric = metricSelect.value === 'road'
    const ranking = municipalityRows.flatMap(item => {
      if (!metric) return [{ ...item, value: item.count }]
      const denominator = municipalityBaselines[item.name]?.[metric.field]
      return denominator > 0 ? [{ ...item, denominator, value: item.count * metric.scale / denominator }] : []
    }).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'sr-Latn'))
    baselineNote.hidden = !metric || isRoadMetric
    roadBaselineNote.hidden = !isRoadMetric
    unavailableNote.hidden = ranking.length === municipalityRows.length
    const shown = expanded ? ranking : ranking.slice(0, 8)
    municipalityChart.replaceChildren(...shown.map(({ name, id, count, denominator, value }) => {
      const selected = municipality.value === String(id)
      const countDescription = formatNumber(count) + ' ' + crashUnit(count)
      const display = metric
        ? (isRoadMetric && value < .01 ? smallRateNumber(value) : rateNumber(value))
        : formatNumber(value)
      const operands = isRoadMetric ? `${countDescription} / ${rateNumber(denominator)} ${t('km')}` : countDescription
      const description = metric ? `${display} ${t(metric.unit)} (${operands})` : countDescription
      return barRow(inCurrentScript(name), value, ranking[0].value, {
        id, selected, display, description,
        select() {
          municipality.value = selected ? '' : String(id)
          commitFilters()
          municipalityChart.querySelector('[data-municipality="' + id + '"]')?.focus({ preventScroll: true })
        },
      })
    }))
    if (!shown.length) municipalityChart.append(element('p', 'chart-empty', t('No municipality values are available for these filters.')))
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
    const weatherMask = Number(weather.value)
    const participantMask = Number(participant.value)
    for (const [day, id, damage, injury, fatal, condition, participants] of data.rows) {
      if (day < start) continue
      if (day > end) break
      if (weatherMask && !(weatherMask & condition)) continue
      if (participantMask && !(participantMask & participants)) continue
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
    municipalityRows = municipalityCounts.map((count, id) => ({ name: data.municipalities[id], count, id }))
      .filter(item => item.count > 0 && (!isBelgrade || belgradeIds.has(item.id)))

    get('analytics-totals').replaceChildren(...summaryCards(totals))
    get('weekday-chart').replaceChildren(...weekdays.map((day, index) =>
      barRow(day, weekdayCounts[index], Math.max(...weekdayCounts))))
    renderTimeline()
    renderRanking()
  }

  const commitFilters = bindCrashFilters({
    from, to, types, municipality, municipalities: data.municipalities,
    weather, hasWeather: catalog.weatherFilter,
    participant, participantTypes: catalog.participantTypes,
    hasBelgrade: belgradeIds.size > 0,
    firstDate: data.firstDate, lastDate: data.lastDate, onChange: update,
  })
  form.onsubmit = event => event.preventDefault()
  get('analytics-page').addEventListener('scroll', hideTooltip, { capture: true })
  window.addEventListener('resize', hideTooltip)
  window.addEventListener('hashchange', hideTooltip)
  period.onchange = update
  metricSelect.onchange = renderRanking
  earlier.onclick = () => { timelinePage -= 1; renderTimeline() }
  later.onclick = () => { timelinePage += 1; renderTimeline() }
  more.onclick = () => { expanded = !expanded; renderRanking() }
  onLanguageChange(() => { updateFormats(); update({ resetPage: false }) })
  updateFormats()
  update({ resetPage: false })

  return () => {
    const params = filterLinkParams(data.municipalities)
    params.set('group', period.value)
    params.set('metric', metricSelect.value)
    if (timelinePage > 0) params.set('timeline', timelinePage)
    if (expanded) params.set('expanded', '1')
    return params
  }
}

export async function startAnalytics() {
  const status = get('analytics-status')
  try {
    const [data, catalog, baselines] = await Promise.all([
      loadGzip(asset('data/analytics.json.gz')).then(response => response.json()),
      loadJSON(asset('data/catalog.json')),
      loadJSON(asset('data/municipality-baselines.json')).catch(error => {
        console.warn('Municipality denominators could not be loaded', error)
        return null
      }),
    ])
    const linkParams = bindDashboard(data, catalog, baselines)
    status.hidden = true
    get('analytics-dashboard').hidden = false
    return linkParams
  } catch (error) {
    status.dataset.i18n = 'Crash statistics could not be loaded. Reload the page to try again.'
    status.textContent = t(status.dataset.i18n)
    console.error(error)
  }
}
