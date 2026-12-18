import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabaseClient'
import {
  AYT_BRANCHES,
  TYT_BRANCHES,
  dateKeyInRange,
  getStudyWeekBucket,
  getTopicDateRange,
  normalizeTopicName,
} from './academic-config'

function formatDateKey(value) {
  const [year, month, day] = String(value || '').split('-').map(Number)
  if (!year || !month || !day) return value || '—'
  return new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(year, month - 1, day))
}

function LegacyTopicResultClassifier({ row, branches, busy, onClassify }) {
  const [selectedBranch, setSelectedBranch] = useState(branches[0] || '')
  return (
    <div className="legacy-classifier-row">
      <div className="legacy-classifier-description">
        <strong>{row.examName} · {row.topicName}</strong>
        <span>{row.examDate} · {row.wrong} yanlış · {row.blank} boş</span>
      </div>
      <select aria-label="Eski konu sonucunun branşı" value={selectedBranch} onChange={(event) => setSelectedBranch(event.target.value)}>
        {branches.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
      <button type="button" className="admin-action-button" disabled={busy} onClick={() => onClassify(row, selectedBranch)}>
        {busy ? 'Kaydediliyor…' : 'Branşa bağla'}
      </button>
    </div>
  )
}

function TopicMetricCard({ item, value, adminToken, onRename, onMerge, onArchive }) {
  return (
    <article className="topic-metric-card">
      <div className="topic-metric-card-title">
        <strong>{item.name}</strong>
        {item.isLegacy && <small>Geçmiş kayıt</small>}
        {!item.is_active && <small>Arşivlendi</small>}
      </div>
      <div className="topic-metric-card-counts">
        <span className="topic-metric-wrong"><b>{value.wrong}</b><small>Yanlış</small></span>
        <span className="topic-metric-blank"><b>{value.blank}</b><small>Boş</small></span>
      </div>
      {adminToken && item.is_active && !item.isLegacy && (
        <div className="topic-row-actions">
          <button type="button" onClick={() => onRename(item)}>Adını değiştir</button>
          <button type="button" onClick={() => onMerge(item)}>Birleştir</button>
          <button type="button" onClick={() => onArchive(item)}>Arşivle</button>
        </div>
      )}
    </article>
  )
}

export default function TopicManagementPage({ exams, adminToken, callAdminFunction }) {
  const [examType, setExamType] = useState('AYT')
  const [branch, setBranch] = useState('AYT Matematik')
  const [periodPreset, setPeriodPreset] = useState('this_week')
  const [catalog, setCatalog] = useState([])
  const [topicMetrics, setTopicMetrics] = useState([])
  const [unclassifiedRows, setUnclassifiedRows] = useState([])
  const [classifyingId, setClassifyingId] = useState('')
  const [periods, setPeriods] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [editingTopic, setEditingTopic] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [mergeTopic, setMergeTopic] = useState(null)
  const [mergeTargetId, setMergeTargetId] = useState('')
  const [saving, setSaving] = useState(false)

  const branches = examType === 'AYT' ? AYT_BRANCHES : TYT_BRANCHES
  const dateRange = useMemo(() => getTopicDateRange(periodPreset), [periodPreset])

  const loadData = async () => {
    try {
      const { data: topicCatalog, error: catalogError } = await supabase
        .from('da_topics')
        .select('id, exam_type, branch, name, normalized_name, is_active, created_at, updated_at')
        .eq('exam_type', examType)
        .eq('branch', branch)
        .order('name', { ascending: true })
      if (catalogError) throw new Error(`Konu havuzu okunamadı: ${catalogError.message}. Önce supabase/20261218-major-update.sql dosyasını Supabase üzerinde çalıştırmalısın.`)
      setError('')

      const inRangeExams = (exams || []).filter((exam) => dateKeyInRange(exam.dateValue, dateRange.startKey, dateRange.endKey))
      const examIds = inRangeExams.map((exam) => exam.id)
      const examById = new Map(inRangeExams.map((exam) => [String(exam.id), exam]))
      const aggregateRows = []
      for (let start = 0; start < examIds.length; start += 200) {
        const ids = examIds.slice(start, start + 200)
        if (!ids.length) continue
        let result = await supabase
          .from('da_topic_results')
          .select('id, exam_id, topic_name, wrong_count, blank_count, branch')
          .in('exam_id', ids)
        if (result.error) {
          result = await supabase
            .from('da_topic_results')
            .select('id, exam_id, topic_name, wrong_count, blank_count')
            .in('exam_id', ids)
        }
        if (result.error) throw result.error
        aggregateRows.push(...(result.data || []))
      }


      const legacyGeneralRows = aggregateRows.filter((row) => {
        const exam = examById.get(String(row.exam_id))
        const hasActivity = Number(row.wrong_count || 0) > 0 || Number(row.blank_count || 0) > 0
        return hasActivity && !row.branch && exam && exam.subject === `${examType} Genel`
      }).map((row) => ({
        id: row.id,
        examId: row.exam_id,
        examName: examById.get(String(row.exam_id))?.name || 'Genel deneme',
        examDate: examById.get(String(row.exam_id))?.dateValue || '',
        topicName: row.topic_name,
        wrong: Number(row.wrong_count || 0),
        blank: Number(row.blank_count || 0),
      }))
      const topicMap = new Map()
      const periodMap = new Map()
      const rangeCursor = new Date(`${dateRange.startKey}T00:00:00`)
      const rangeEnd = new Date(`${dateRange.endKey}T00:00:00`)
      const monthlyView = periodPreset === 'this_month' || periodPreset === 'last_month'
      const monthEnd = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth() + 1, 0)
      const monthEndKey = `${monthEnd.getFullYear()}-${String(monthEnd.getMonth() + 1).padStart(2, '0')}-${String(monthEnd.getDate()).padStart(2, '0')}`

      const getDisplayBucket = (value) => {
        const date = value instanceof Date
          ? new Date(value)
          : new Date(`${String(value || '').slice(0, 10)}T00:00:00`)
        if (Number.isNaN(date.getTime())) return null
        date.setHours(0, 0, 0, 0)

        // Pazartesi kayıtları, önceki Salı-Pazar haftasının kontrol gününe dahildir.
        if (date.getDay() === 1) date.setDate(date.getDate() - 1)
        const bucket = getStudyWeekBucket(date)
        if (!bucket || bucket.endKey < dateRange.startKey || bucket.startKey > dateRange.endKey) return null

        const displayEndLimit = monthlyView ? monthEndKey : dateRange.endKey
        return {
          ...bucket,
          startKey: bucket.startKey < dateRange.startKey ? dateRange.startKey : bucket.startKey,
          endKey: bucket.endKey > displayEndLimit ? displayEndLimit : bucket.endKey,
          type: 'study',
        }
      }

      // Ay görünümünde yalnızca bugün veya daha önce başlamış haftaları göster; gelecek haftaları boş blok olarak üretme.
      const today = new Date()
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      while (rangeCursor <= rangeEnd) {
        const bucket = getDisplayBucket(rangeCursor)
        if (bucket && (!monthlyView || bucket.startKey <= todayKey)) periodMap.set(bucket.key, bucket)
        rangeCursor.setDate(rangeCursor.getDate() + 1)
      }

      const addMetric = (name, dateValue, wrong, blank) => {
        const cleanName = String(name || '').trim()
        const wrongCount = Number(wrong || 0)
        const blankCount = Number(blank || 0)
        if (!cleanName || (wrongCount <= 0 && blankCount <= 0)) return
        const bucket = getDisplayBucket(dateValue)
        if (!bucket) return
        const topicKey = normalizeTopicName(cleanName)
        const key = `${topicKey}::${bucket.key}`
        const current = topicMap.get(key) || { name: cleanName, topicKey, periodKey: bucket.key, wrong: 0, blank: 0 }
        current.wrong += wrongCount
        current.blank += blankCount
        topicMap.set(key, current)
        periodMap.set(bucket.key, bucket)
      }

      aggregateRows.forEach((row) => {
        const exam = examById.get(String(row.exam_id))
        const rowBranch = row.branch || exam?.subject
        if (rowBranch !== branch) return
        if (exam && (exam.subject === 'AYT Genel' || exam.subject === 'TYT Genel') && !row.branch) return
        addMetric(row.topic_name, exam?.dateValue, row.wrong_count, row.blank_count)
      })

      let chronologicalPeriods = [...periodMap.values()]
        .sort((a, b) => a.startKey.localeCompare(b.startKey))
        .map((period, index) => ({
          ...period,
          firstWeekNumber: index + 1,
          lastWeekNumber: index + 1,
        }))

      if (monthlyView && chronologicalPeriods.length > 4) {
        // En fazla dört blok gösterilir. Daha eski haftalar ilk blokta birleştirilir; toplamlar korunur.
        const folded = chronologicalPeriods.slice(0, chronologicalPeriods.length - 3)
        const remaining = chronologicalPeriods.slice(-3)
        const first = folded[0]
        const lastFolded = folded[folded.length - 1]
        const mergedKey = `month-first-${first.key}-${lastFolded.key}`
        const mergedMetrics = new Map()

        folded.forEach((bucket) => {
          topicMap.forEach((metric) => {
            if (metric.periodKey !== bucket.key) return
            const current = mergedMetrics.get(metric.topicKey) || {
              ...metric,
              periodKey: mergedKey,
              wrong: 0,
              blank: 0,
            }
            current.wrong += metric.wrong
            current.blank += metric.blank
            mergedMetrics.set(metric.topicKey, current)
          })
        })

        for (const [key, metric] of topicMap.entries()) {
          if (folded.some((bucket) => bucket.key === metric.periodKey)) topicMap.delete(key)
        }
        mergedMetrics.forEach((metric) => topicMap.set(`${metric.topicKey}::${mergedKey}`, metric))
        chronologicalPeriods = [{
          ...first,
          key: mergedKey,
          endKey: lastFolded.endKey,
          lastWeekNumber: lastFolded.lastWeekNumber,
          merged: folded.length > 1,
        }, ...remaining]
      }

      const currentBucket = getDisplayBucket(todayKey)
      const weekList = [...chronologicalPeriods].reverse().map((period) => {
        if (periodPreset === 'this_week') return { ...period, title: 'Bu hafta' }
        if (periodPreset === 'last_week') return { ...period, title: 'Geçen hafta' }
        if (periodPreset === 'this_month' && currentBucket?.key === period.key) {
          return { ...period, title: 'Bu hafta' }
        }
        const title = period.merged
          ? `${period.firstWeekNumber}.–${period.lastWeekNumber}. Hafta`
          : `${period.firstWeekNumber}. Hafta`
        return { ...period, title }
      })
      const metricsByTopic = new Map()
      topicMap.forEach((metric) => {
        const current = metricsByTopic.get(metric.topicKey) || { name: metric.name, weeks: {} }
        current.weeks[metric.periodKey] = { wrong: metric.wrong, blank: metric.blank }
        metricsByTopic.set(metric.topicKey, current)
      })

      const allTopics = new Map((topicCatalog || []).map((item) => [item.normalized_name || normalizeTopicName(item.name), item]))
      metricsByTopic.forEach((metric, key) => {
        if (!allTopics.has(key)) {
          allTopics.set(key, {
            id: `legacy-${key}`,
            exam_type: examType,
            branch,
            name: metric.name,
            normalized_name: key,
            is_active: true,
            isLegacy: true,
          })
        }
      })

      setCatalog([...allTopics.values()].sort((a, b) => a.name.localeCompare(b.name, 'tr')))
      setTopicMetrics([...metricsByTopic.values()])
      setPeriods(weekList)
      setUnclassifiedRows(legacyGeneralRows)
    } catch (loadError) {
      setError(loadError?.message || 'Konu yönetimi verileri yüklenemedi.')
      setCatalog([])
      setTopicMetrics([])
      setPeriods([])
      setUnclassifiedRows([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    Promise.resolve().then(() => {
      if (active) return loadData()
      return undefined
    })
    return () => { active = false }
    // Data refresh is intentionally tied to the selected filters and the exam list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examType, branch, periodPreset, exams])

  const catalogByKey = useMemo(() => new Map(catalog.map((item) => [item.normalized_name || normalizeTopicName(item.name), item])), [catalog])
  const activeTopics = catalog.filter((item) => item.is_active)
  const getTopicCardsForPeriod = (period) => topicMetrics.flatMap((metric) => {
    const value = metric.weeks?.[period.key]
    if (!value || (Number(value.wrong || 0) <= 0 && Number(value.blank || 0) <= 0)) return []
    const key = normalizeTopicName(metric.name)
    const item = catalogByKey.get(key) || {
      id: `legacy-${key}`, name: metric.name, normalized_name: key, is_active: true, isLegacy: true,
    }
    return [{ item, value }]
  }).sort((left, right) => (
    Number(right.value.wrong || 0) - Number(left.value.wrong || 0)
    || Number(right.value.blank || 0) - Number(left.value.blank || 0)
    || left.item.name.localeCompare(right.item.name, 'tr')
  ))
  const topicActivityCount = new Set(topicMetrics.map((metric) => normalizeTopicName(metric.name))).size
  const formatPeriod = (item) => {
    const range = `${formatDateKey(item.startKey)} – ${formatDateKey(item.endKey)}`
    return `${item.title || ''}${item.title ? ' · ' : ''}${range}${item.merged ? ' (birleşik)' : ''}`
  }

  const classifyLegacyTopic = async (row, selectedBranch) => {
    if (!adminToken || classifyingId) return
    setClassifyingId(row.id)
    setError('')
    setNotice('')
    try {
      await callAdminFunction('classify_legacy_topic_result', { topic_result_id: row.id, branch: selectedBranch }, adminToken)
      setNotice(`“${row.topicName}” konusu ${selectedBranch} branşına bağlandı.`)
      await loadData()
    } catch (classificationError) {
      setError(classificationError?.message || 'Eski konu sonucu sınıflandırılamadı.')
    } finally {
      setClassifyingId('')
    }
  }

  const runTopicAction = async (payload, successMessage) => {
    if (!adminToken || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await callAdminFunction('manage_topic', payload, adminToken)
      setNotice(successMessage)
      setEditingTopic(null)
      setMergeTopic(null)
      setMergeTargetId('')
      await loadData()
    } catch (actionError) {
      setError(actionError?.message || 'Konu işlemi tamamlanamadı.')
    } finally {
      setSaving(false)
    }
  }

  const beginRename = (item) => {
    if (item.isLegacy) {
      setError('Bu geçmiş konu kaydı henüz konu havuzuna bağlanmamış. Migration dosyasını uyguladıktan sonra yeniden yükle.')
      return
    }
    setEditingTopic(item)
    setRenameValue(item.name)
  }

  const saveRename = () => {
    const nextName = renameValue.trim()
    if (!nextName || nextName.length > 120) {
      setError('Konu adı 1–120 karakter arasında olmalı.')
      return
    }
    runTopicAction({ mode: 'rename', topic_id: editingTopic.id, new_name: nextName }, 'Konu adı güncellendi; geçmiş kayıtların konu bağlantısı korundu.')
  }

  const beginMerge = (item) => {
    if (item.isLegacy) {
      setError('Geçmiş konu kaydı havuza bağlanmadan birleştirilemez. Migration dosyasını uyguladıktan sonra yeniden yükle.')
      return
    }
    setMergeTopic(item)
    setMergeTargetId('')
  }

  const saveMerge = () => {
    if (!mergeTopic || !mergeTargetId || mergeTargetId === mergeTopic.id) return
    runTopicAction({ mode: 'merge', topic_id: mergeTopic.id, target_topic_id: mergeTargetId }, 'Konular birleştirildi. Eski deneme ve soru geçmişi hedef konuda toplandı.')
  }

  const archiveTopic = (item) => {
    if (item.isLegacy) {
      setError('Bu geçmiş konu kaydı katalogda bulunmuyor. Eski kayıtları korumak için doğrudan silme yapılmadı.')
      return
    }
    const confirmed = window.confirm(`“${item.name}” konusu yeni seçim listesinden kaldırılacak. Geçmiş deneme ve soru kayıtları silinmeyecek. Devam edilsin mi?`)
    if (confirmed) runTopicAction({ mode: 'archive', topic_id: item.id }, 'Konu seçim havuzundan arşivlendi; geçmiş kayıtlar korundu.')
  }

  return (
    <section className="subpage-section topic-manager-page">
      <div className="subpage-heading">
        <div>
          <span className="section-kicker">KONU HAVUZU VE GEÇMİŞ</span>
          <h1>Konu Yönetimi</h1>
        </div>
        <span className="result-count">{topicActivityCount} konuda kayıt</span>
      </div>

      <section className="detail-panel topic-filter-panel">
        <div className="solve-filter-grid topic-filter-grid">
          <label className="form-field">
            <span>Sınav türü</span>
            <select value={examType} onChange={(event) => { const next = event.target.value; setLoading(true); setExamType(next); setBranch(next === 'AYT' ? AYT_BRANCHES[0] : TYT_BRANCHES[0]) }}>
              <option value="AYT">AYT</option>
              <option value="TYT">TYT</option>
            </select>
          </label>
          <label className="form-field">
            <span>Branş</span>
            <select value={branch} onChange={(event) => { setLoading(true); setBranch(event.target.value) }}>
              {branches.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="form-field">
            <span>Zaman aralığı</span>
            <select value={periodPreset} onChange={(event) => { setLoading(true); setPeriodPreset(event.target.value) }}>
              <option value="this_week">Bu hafta</option>
              <option value="last_week">Geçen hafta</option>
              <option value="this_month">Bu ay</option>
              <option value="last_month">Geçen ay</option>
            </select>
          </label>
        </div>
        <p className="topic-filter-caption">Aylık görünümler haftalara ayrılır ve en güncel hafta en üstte gösterilir.</p>
      </section>

      {error && <div className="solve-alert error" role="alert">{error}</div>}
      {notice && <div className="solve-alert" role="status">{notice}</div>}

      {unclassifiedRows.length > 0 && (
        <section className="detail-panel legacy-classification-panel">
          <div className="panel-heading"><div><span className="section-kicker">ESKİ GENEL DENEME KAYITLARI</span><h2>Branşı eksik konu sonuçları</h2></div><span className="result-count">{unclassifiedRows.length} kayıt</span></div>
          <p>Bu konu sonuçları eski genel denemelerde branş bilgisi olmadan kaydedilmiş. Yanlış/boş toplamlarını doğru branşa taşımak için her satırı elle sınıflandır.</p>
          {adminToken ? (
            <div className="legacy-classification-list">
              {unclassifiedRows.map((row) => <LegacyTopicResultClassifier key={row.id} row={row} branches={branches} busy={classifyingId === row.id} onClassify={classifyLegacyTopic} />)}
            </div>
          ) : <p className="topic-readonly-note">Bu kayıtlar ancak yönetici modunda branşa atanabilir.</p>}
        </section>
      )}

      <section className="detail-panel topic-catalog-panel">
        <div className="panel-heading">
          <div><span className="section-kicker">SEÇİLİ BRANŞ</span><h2>{branch} · {periodPreset === 'this_week' ? 'Bu hafta' : periodPreset === 'last_week' ? 'Geçen hafta' : periodPreset === 'this_month' ? 'Bu ay' : 'Geçen ay'}</h2></div>
          <span className="result-count">{topicActivityCount} konu</span>
        </div>
        {loading ? (
          <div className="empty-state">Konu ve geçmiş kayıtları yükleniyor…</div>
        ) : periods.length ? (
          (periodPreset === 'this_month' || periodPreset === 'last_month') ? (
            <div className="topic-week-blocks">
              {periods.map((period) => {
                const topicCards = getTopicCardsForPeriod(period)
                return (
                  <article className="topic-week-block" key={period.key}>
                    <div className="topic-week-block-heading">
                      <div>
                        <span className="section-kicker">HAFTALIK KONU ÖZETİ</span>
                        <h3>{formatPeriod(period)}</h3>
                      </div>
                      <span className="result-count">{topicCards.length} konu</span>
                    </div>
                    {topicCards.length ? (
                      <div className="topic-metric-grid">
                        {topicCards.map(({ item, value }) => <TopicMetricCard key={`${period.key}-${item.id}`} item={item} value={value} adminToken={adminToken} onRename={beginRename} onMerge={beginMerge} onArchive={archiveTopic} />)}
                      </div>
                    ) : (
                      <div className="topic-week-empty">Bu hafta bu branşta yanlış veya boş konu kaydı yok.</div>
                    )}
                  </article>
                )
              })}
            </div>
          ) : (
            <>
              {periods.length > 0 && getTopicCardsForPeriod(periods[0]).length ? (
                <div className="topic-metric-grid">
                  {getTopicCardsForPeriod(periods[0]).map(({ item, value }) => <TopicMetricCard key={item.id} item={item} value={value} adminToken={adminToken} onRename={beginRename} onMerge={beginMerge} onArchive={archiveTopic} />)}
                </div>
              ) : (
                <div className="topic-week-empty">Seçilen dönemde {branch} için yanlış veya boş konu kaydı bulunmuyor.</div>
              )}
            </>
          )
        ) : (
          <div className="empty-state">Seçilen dönemde henüz kayıt bulunmuyor.</div>
        )}
        {!adminToken && <p className="topic-readonly-note">Konu istatistikleri herkese açıktır. Konu adını değiştirme, birleştirme ve arşivleme işlemleri yalnızca yönetici modunda yapılabilir.</p>}
      </section>

      {editingTopic && (
        <div className="monthly-modal-backdrop" role="presentation">
          <section className="monthly-modal" role="dialog" aria-modal="true" aria-labelledby="topic-rename-title">
            <span className="section-kicker">KONU DÜZENLEME</span>
            <h2 id="topic-rename-title">Konu adını değiştir</h2>
            <label className="form-field"><span>Yeni konu adı</span><input value={renameValue} maxLength={120} onChange={(event) => setRenameValue(event.target.value)} /></label>
            <p>Bu branşa bağlı geçmiş konu ve soru kayıtlarındaki konu adı da aynı işlem içinde güncellenir.</p>
            <div className="monthly-modal-actions">
              <button type="button" className="monthly-secondary-button" onClick={() => setEditingTopic(null)} disabled={saving}>Vazgeç</button>
              <button type="button" className="admin-action-button" onClick={saveRename} disabled={saving}>{saving ? 'Kaydediliyor…' : 'Adı güncelle'}</button>
            </div>
          </section>
        </div>
      )}

      {mergeTopic && (
        <div className="monthly-modal-backdrop" role="presentation">
          <section className="monthly-modal" role="dialog" aria-modal="true" aria-labelledby="topic-merge-title">
            <span className="section-kicker">KONU BİRLEŞTİRME</span>
            <h2 id="topic-merge-title">“{mergeTopic.name}” konusunu birleştir</h2>
            <p>Kaynak konunun geçmiş yanlış/boş sayıları hedef konuya taşınır. Aynı denemede oluşan tekrar konu satırları toplanır; soru kayıtlarının bağlantısı korunur.</p>
            <label className="form-field"><span>Hedef konu</span>
              <select value={mergeTargetId} onChange={(event) => setMergeTargetId(event.target.value)}>
                <option value="">Hedef konu seç</option>
                {activeTopics.filter((item) => item.id !== mergeTopic.id).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <div className="monthly-modal-actions">
              <button type="button" className="monthly-secondary-button" onClick={() => setMergeTopic(null)} disabled={saving}>Vazgeç</button>
              <button type="button" className="admin-action-button" onClick={saveMerge} disabled={saving || !mergeTargetId}>{saving ? 'Birleştiriliyor…' : 'Konuları birleştir'}</button>
            </div>
          </section>
        </div>
      )}
    </section>
  )
}
