export const AYT_BRANCHES = [
  'AYT Matematik',
  'AYT Fizik',
  'AYT Kimya',
  'AYT Biyoloji',
]

export const TYT_BRANCHES = [
  'TYT Matematik',
  'TYT Türkçe',
  'TYT Fen',
  'TYT Sosyal',
]

export const SUBJECTS = [
  'AYT Genel',
  'TYT Genel',
  ...AYT_BRANCHES,
  ...TYT_BRANCHES,
]

export const GENERAL_SUBJECTS = ['AYT Genel', 'TYT Genel']

export function examTypeForSubject(subject) {
  if (String(subject || '').startsWith('AYT')) return 'AYT'
  if (String(subject || '').startsWith('TYT')) return 'TYT'
  return ''
}

export function branchesForExamType(examType) {
  if (examType === 'AYT') return AYT_BRANCHES
  if (examType === 'TYT') return TYT_BRANCHES
  return []
}

export function isGeneralSubject(subject) {
  return GENERAL_SUBJECTS.includes(subject)
}

export function normalizeTopicName(name) {
  return String(name || '').trim().toLowerCase()
}

export function localDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseLocalDate(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''))
  if (!match) return null
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  date.setHours(0, 0, 0, 0)
  return date
}

export function getStudyWeekBucket(dateValue) {
  const date = dateValue instanceof Date ? new Date(dateValue) : parseLocalDate(String(dateValue || '').slice(0, 10))
  if (!date || Number.isNaN(date.getTime())) return null
  date.setHours(0, 0, 0, 0)

  if (date.getDay() === 1) {
    const key = localDateKey(date)
    return {
      key: `monday-${key}`,
      startKey: key,
      endKey: key,
      label: `${key} · Pazartesi kontrol`,
      type: 'monday',
    }
  }

  const daysUntilMonday = (8 - date.getDay()) % 7
  const reviewMonday = new Date(date)
  reviewMonday.setDate(reviewMonday.getDate() + daysUntilMonday)
  const start = new Date(reviewMonday)
  start.setDate(start.getDate() - 6)
  const end = new Date(reviewMonday)
  end.setDate(end.getDate() - 1)
  const startKey = localDateKey(start)
  const endKey = localDateKey(end)
  return {
    key: localDateKey(reviewMonday),
    startKey,
    endKey,
    label: `${startKey} – ${endKey} · Salı-Pazar`,
    type: 'study',
  }
}

export function getTopicDateRange(preset, today = new Date()) {
  const end = new Date(today)
  end.setHours(0, 0, 0, 0)
  const start = new Date(end)
  if (preset === 'this_week' || preset === 'last_week') {
    const day = end.getDay()
    const daysUntilMonday = day === 1 ? 0 : (8 - day) % 7
    const reviewMonday = new Date(end)
    reviewMonday.setDate(reviewMonday.getDate() + daysUntilMonday + (preset === 'last_week' ? -7 : 0))
    start.setTime(reviewMonday.getTime())
    start.setDate(start.getDate() - 6)
    end.setTime(reviewMonday.getTime())
    // Current week ends Sunday unless today is the separate Monday review day.
    // Previous week includes its Monday review day as a separate table column.
    if (preset === 'last_week' || day === 1) end.setDate(end.getDate())
    else end.setDate(end.getDate() - 1)
  } else if (preset === 'last_7_days') {
    start.setDate(start.getDate() - 6)
  } else if (preset === 'last_30_days') {
    start.setDate(start.getDate() - 29)
  } else if (preset === 'this_month') {
    start.setDate(1)
  } else if (preset === 'last_month') {
    start.setDate(1)
    start.setMonth(start.getMonth() - 1)
    end.setDate(0)
  }

  return { startKey: localDateKey(start), endKey: localDateKey(end) }
}

export function dateKeyInRange(dateValue, startKey, endKey) {
  const key = String(dateValue || '').slice(0, 10)
  return Boolean(key && key >= startKey && key <= endKey)
}
