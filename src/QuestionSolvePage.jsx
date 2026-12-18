import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabaseClient'
import { AYT_BRANCHES, TYT_BRANCHES, examTypeForSubject, isGeneralSubject } from './academic-config'

const IMAGE_BUCKET = 'da-question-images'

function publicImageUrl(path) {
  const { data } = supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path)
  return data?.publicUrl || ''
}

async function fetchQuestionImages(question) {
  const { data, error } = await supabase
    .from('da_question_images')
    .select('id, question_id, storage_path, original_name, mime_type, size_bytes, created_at')
    .eq('question_id', question.id)
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data || []).map((row) => ({
    id: row.id,
    name: row.original_name || 'Soru fotoğrafı',
    url: publicImageUrl(row.storage_path),
    correctOption: question.correctOption || '',
  }))
}

function toQuestionStatus(status) {
  return status === 'wrong' ? 'Yanlış' : 'Boş'
}

function filterQuestionsBySelection(pool, selection) {
  return pool.filter((question) => {
    if (question.examType !== selection.examType) return false
    if (selection.branch !== 'all' && question.branch !== selection.branch) return false
    if (selection.topic !== 'all' && question.topic !== selection.topic) return false
    if (selection.status !== 'mixed' && question.status !== selection.status) return false
    return true
  })
}

function pickNextQuestion(pool, seenIds) {
  if (!pool.length) return null
  const seen = new Set(seenIds)
  const unsolved = pool.filter((question) => !question.solvedAt)
  const unseenUnsolved = unsolved.filter((question) => !seen.has(question.id))
  const unseenAny = pool.filter((question) => !seen.has(question.id))
  // Önce oturumda henüz görülmemiş çözülmemiş sorular; bunlar görüldükten sonra
  // oturumda henüz görülmemiş çözülmüş sorular da yeniden gelebilir.
  const choices = unseenUnsolved.length ? unseenUnsolved : unseenAny.length ? unseenAny : pool
  return choices[Math.floor(Math.random() * choices.length)] || null
}

export default function QuestionSolvePage({ exams, adminToken, callAdminFunction, onToggleReview, onOpenExam, onAnnotateImage, reviewUpdatingId }) {
  const [questions, setQuestions] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [examType, setExamType] = useState('AYT')
  const [branch, setBranch] = useState('all')
  const [topic, setTopic] = useState('all')
  const [status, setStatus] = useState('mixed')
  const [currentQuestion, setCurrentQuestion] = useState(null)
  const [seenIds, setSeenIds] = useState([])
  const [answerVisible, setAnswerVisible] = useState(false)
  // null = henüz kontrol edilmedi; false yalnızca sorgu tamamlanıp kolonun eksik olduğu anlaşıldığında kullanılır.
  const [solveProgressAvailable, setSolveProgressAvailable] = useState(null)
  const [solvingUpdate, setSolvingUpdate] = useState(false)
  const pendingNextQuestionRef = useRef(false)
  const filtersRef = useRef({ examType, branch, topic, status })

  useEffect(() => {
    filtersRef.current = { examType, branch, topic, status }
  }, [examType, branch, topic, status])

  useEffect(() => {
    let active = true
    const loadQuestions = async () => {
      setLoading(true)
      setLoadError('')
      try {
        const allRows = []
        let offset = 0
        let progressColumnAvailable = true

        while (true) {
          let result = await supabase
            .from('da_questions')
            .select('id, exam_id, question_number, topic_name, status, error_type, note, correct_option, needs_review, created_at, exam_type, branch, solved_at')
            .not('exam_id', 'is', null)
            .order('created_at', { ascending: false })
            .range(offset, offset + 999)

          if (result.error) {
            progressColumnAvailable = false
            result = await supabase
              .from('da_questions')
              .select('id, exam_id, question_number, topic_name, status, error_type, note, correct_option, needs_review, created_at, exam_type, branch')
              .not('exam_id', 'is', null)
              .order('created_at', { ascending: false })
              .range(offset, offset + 999)
          }

          // Older deployments may not yet have question classification columns either.
          if (result.error) {
            progressColumnAvailable = false
            result = await supabase
              .from('da_questions')
              .select('id, exam_id, question_number, topic_name, status, error_type, note, correct_option, needs_review, created_at')
              .not('exam_id', 'is', null)
              .order('created_at', { ascending: false })
              .range(offset, offset + 999)
          }

          if (result.error) throw result.error
          const pageRows = result.data || []
          allRows.push(...pageRows)
          if (pageRows.length < 1000) break
          offset += 1000
        }

        // Görsel metaverisini tüm arşiv için seri seri indirmek yerine seçilen soru için yükle.
        // Böylece sayfa açılışı, arşivdeki toplam fotoğraf sayısından daha az etkilenir.
        const examById = new Map((exams || []).map((exam) => [String(exam.id), exam]))

        const mapped = allRows.flatMap((row) => {
          // Soru Çöz yalnızca bir denemeye bağlı yanlış/boş soruları kullanır.
          if (!row.exam_id) return []
          const exam = examById.get(String(row.exam_id))
          if (!exam) return []
          const subject = exam.sourceSubject || exam.subject
          const inferredType = examTypeForSubject(subject)
          const inferredBranch = isGeneralSubject(subject) ? '' : subject
          const resolvedBranch = row.branch || inferredBranch
          const resolvedType = row.exam_type || inferredType
          if (!resolvedType || !resolvedBranch) return []
          if (row.status !== 'wrong' && row.status !== 'blank') return []

          return [{
            id: row.id,
            examId: row.exam_id,
            exam,
            examType: resolvedType,
            branch: resolvedBranch,
            number: row.question_number,
            topic: String(row.topic_name || '').trim() || 'Konu belirtilmedi',
            status: row.status,
            statusLabel: toQuestionStatus(row.status),
            errorType: row.error_type || '',
            note: row.note || '',
            correctOption: row.correct_option || '',
            needsReview: Boolean(row.needs_review),
            createdAt: row.created_at || '',
            solvedAt: row.solved_at || null,
            images: [],
            imagesLoaded: false,
          }]
        })
        if (active) {
          setQuestions(mapped)
          setSolveProgressAvailable(progressColumnAvailable)
          if (pendingNextQuestionRef.current) {
            pendingNextQuestionRef.current = false
            const availableQuestions = filterQuestionsBySelection(mapped, filtersRef.current)
            const picked = pickNextQuestion(availableQuestions, [])
            setCurrentQuestion(picked)
            setSeenIds(picked ? [picked.id] : [])
            setAnswerVisible(false)
            if (picked) {
              void fetchQuestionImages(picked).then((images) => {
                if (!active) return
                setQuestions((current) => current.map((item) => item.id === picked.id ? { ...item, images, imagesLoaded: true } : item))
                setCurrentQuestion((current) => current?.id === picked.id ? { ...current, images, imagesLoaded: true } : current)
              }).catch((error) => {
                if (active) setLoadError(error?.message || 'Soru görselleri yüklenemedi.')
              })
            }
          }
        }
      } catch (error) {
        pendingNextQuestionRef.current = false
        if (active) setLoadError(error?.message || 'Soru arşivi yüklenemedi.')
      } finally {
        if (active) setLoading(false)
      }
    }

    void loadQuestions()
    return () => { active = false }
  }, [exams])

  const branchOptions = examType === 'AYT' ? AYT_BRANCHES : TYT_BRANCHES
  const topicsForFilters = useMemo(() => [...new Set(questions
    .filter((question) => question.examType === examType)
    .filter((question) => branch === 'all' || question.branch === branch)
    .map((question) => question.topic)
    .filter((value) => value && value !== 'Konu belirtilmedi'))]
    .sort((a, b) => a.localeCompare(b, 'tr')), [questions, examType, branch])

  const filteredQuestions = useMemo(() => questions.filter((question) => {
    if (question.examType !== examType) return false
    if (branch !== 'all' && question.branch !== branch) return false
    if (topic !== 'all' && question.topic !== topic) return false
    if (status !== 'mixed' && question.status !== status) return false
    return true
  }), [questions, examType, branch, topic, status])

  const resetSession = (update) => {
    setCurrentQuestion(null)
    setSeenIds([])
    setAnswerVisible(false)
    update()
  }

  const getNextQuestion = () => {
    // Sayfa ilk açıldığında arşiv arka planda yükleniyor olabilir.
    // Tıklamayı kaydet ve arşiv hazır olur olmaz soruyu getir.
    if (loading) {
      pendingNextQuestionRef.current = true
      return
    }
    const picked = pickNextQuestion(filteredQuestions, seenIds)
    setCurrentQuestion(picked)
    if (picked) setSeenIds((current) => current.includes(picked.id) ? current : [...current, picked.id])
    setAnswerVisible(false)
    if (picked) void loadImagesForQuestion(picked)
  }

  const loadImagesForQuestion = async (question) => {
    try {
      const images = await fetchQuestionImages(question)
      setQuestions((current) => current.map((item) => item.id === question.id ? { ...item, images, imagesLoaded: true } : item))
      setCurrentQuestion((current) => current?.id === question.id ? { ...current, images, imagesLoaded: true } : current)
    } catch (error) {
      setLoadError(error?.message || 'Soru görselleri yüklenemedi.')
      setCurrentQuestion((current) => current?.id === question.id ? { ...current, imagesLoaded: true } : current)
    }
  }

  const markSolvedAndContinue = async () => {
    if (!adminToken || !solveProgressAvailable || !currentQuestion || solvingUpdate) return
    setSolvingUpdate(true)
    setLoadError('')
    try {
      const result = await callAdminFunction('set_question_solved', {
        question_id: currentQuestion.id,
        solved: true,
      }, adminToken)
      const solvedAt = result.question?.solved_at || new Date().toISOString()
      const updatedQuestions = questions.map((question) => question.id === currentQuestion.id
        ? { ...question, solvedAt }
        : question)
      setQuestions(updatedQuestions)
      const updatedFilteredQuestions = filterQuestionsBySelection(updatedQuestions, filtersRef.current)
      const picked = pickNextQuestion(updatedFilteredQuestions, seenIds)
      setCurrentQuestion(picked)
      if (picked) {
        setSeenIds((current) => current.includes(picked.id) ? current : [...current, picked.id])
        void loadImagesForQuestion(picked)
      }
      setAnswerVisible(false)
    } catch (error) {
      setLoadError(error?.message || 'Çözüldü bilgisi kaydedilemedi.')
    } finally {
      setSolvingUpdate(false)
    }
  }

  const currentExamLabel = currentQuestion?.exam
    ? `${currentQuestion.exam.name} · ${currentQuestion.exam.date}`
    : ''
  const imageCount = currentQuestion?.images?.length || 0
  const solvedCount = filteredQuestions.filter((question) => Boolean(question.solvedAt)).length
  const solvedPercentage = filteredQuestions.length ? (solvedCount / filteredQuestions.length) * 100 : 0

  return (
    <section className="subpage-section solve-page">
      <div className="subpage-heading">
        <div>
          <span className="section-kicker">DENEME SORULARINDAN</span>
          <h1>Soru Çöz</h1>
        </div>
        {!loading && <span className="result-count">{filteredQuestions.length} uygun soru</span>}
      </div>

      <section className="detail-panel solve-filter-panel">
        <div className="solve-filter-grid">
          <label className="form-field">
            <span>Sınav türü</span>
            <select value={examType} onChange={(event) => resetSession(() => { setExamType(event.target.value); setBranch('all'); setTopic('all') })}>
              <option value="TYT">TYT</option>
              <option value="AYT">AYT</option>
            </select>
          </label>
          <label className="form-field">
            <span>Branş</span>
            <select value={branch} onChange={(event) => resetSession(() => { setBranch(event.target.value); setTopic('all') })}>
              <option value="all">Karışık · Tüm branşlar</option>
              {branchOptions.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="form-field">
            <span>Konu</span>
            <select value={topic} onChange={(event) => resetSession(() => setTopic(event.target.value))}>
              <option value="all">Karışık · Tüm konular</option>
              {topicsForFilters.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="form-field">
            <span>Soru durumu</span>
            <select value={status} onChange={(event) => resetSession(() => setStatus(event.target.value))}>
              <option value="mixed">Karışık · Yanlış ve boş</option>
              <option value="wrong">Yalnızca yanlış</option>
              <option value="blank">Yalnızca boş</option>
            </select>
          </label>
        </div>
        <div className="solve-filter-footer">
          <span>Çözülmemiş sorular önce gelir; filtre değişince sayaç seçime göre yeniden hesaplanır.</span>
          <button type="button" className="admin-action-button" onClick={getNextQuestion} disabled={!loading && filteredQuestions.length === 0}>
            {currentQuestion ? 'Sonraki rastgele soru' : 'Rastgele soru getir'}
          </button>
        </div>
        {!loading && <div className="solve-progress-panel" aria-live="polite">
          <div className="solve-progress-heading">
            <strong>{solvedCount} / {filteredQuestions.length} soru çözüldü</strong>
            <span>{Math.round(solvedPercentage)}%</span>
          </div>
          <div className="solve-progress-track"><span style={{ width: `${solvedPercentage}%` }} /></div>
          {adminToken && solveProgressAvailable === false && <p>Çözüm takibi için Supabase üzerinde <code>supabase/20261218-question-solve-progress.sql</code> dosyasını çalıştırmalısın.</p>}
          {!adminToken && <p>Çözüm durumunu kaydetme ve tekrar listesine ekleme işlemleri yalnızca yönetici modunda kullanılabilir.</p>}
        </div>}
      </section>

      {loadError && <div className="solve-alert error" role="alert">{loadError}</div>}
      {loading ? (
        <section className="detail-panel empty-state solve-start-panel">
          <span className="solve-start-icon">✦</span>
          <h2>Rastgele soru çöz</h2>
          <p>Filtrelerini seçip “Rastgele soru getir” düğmesine bas.</p>
        </section>
      ) : !filteredQuestions.length ? (
        <section className="detail-panel empty-state">
          Bu filtrelere uygun denemeye bağlı soru bulunamadı. Seçtiğin branşta yanlış/boş soruların bulunduğundan emin ol.
        </section>
      ) : currentQuestion ? (
        <section className="detail-panel solve-question-panel">
          <div className="solve-question-heading">
            <div>
              <span className="section-kicker">{currentExamLabel}</span>
              <h2>{currentQuestion.number ? `Soru ${currentQuestion.number}` : 'Arşiv sorusu'} · {currentQuestion.topic}</h2>
              <p>{currentQuestion.branch} <i /> {currentQuestion.statusLabel}</p>
            </div>
            <details className="solve-actions-dropdown">
              <summary>İşlemler <span>⌄</span></summary>
              <div className="solve-actions-menu">
                <button type="button" disabled={!currentQuestion.correctOption} onClick={() => setAnswerVisible((value) => !value)}>
                  {answerVisible ? 'Doğru cevabı gizle' : 'Doğru cevabı göster'}
                </button>
                {adminToken && (
                  <button type="button" disabled={reviewUpdatingId === currentQuestion.id} onClick={async () => {
                    const changed = await onToggleReview(currentQuestion)
                    if (changed) setCurrentQuestion((current) => current ? { ...current, needsReview: !current.needsReview } : current)
                  }}>
                    {reviewUpdatingId === currentQuestion.id ? 'Kaydediliyor…' : currentQuestion.needsReview ? 'Tekrar listesinden çıkar' : 'Tekrar listesine ekle'}
                  </button>
                )}
                {currentQuestion.exam && (
                  <button type="button" onClick={() => onOpenExam(currentQuestion.exam)}>Orijinal denemeyi aç</button>
                )}
              </div>
            </details>
          </div>

          <div className="solve-question-content">
            {imageCount > 0 ? (
              <div className="solve-image-grid">
                {currentQuestion.images.map((image) => (
                  <button
                    key={image.id}
                    type="button"
                    className="solve-image-button"
                    onClick={() => onAnnotateImage?.(image)}
                    title="Görseli aç ve üzerine çiz"
                  >
                    <img src={image.url} alt={image.name} loading="lazy" />
                    <span>Çözmek için görsele dokun</span>
                  </button>
                ))}
              </div>
            ) : currentQuestion.imagesLoaded ? (
              <div className="solve-no-image">Bu soru kaydına fotoğraf eklenmemiş.</div>
            ) : (
              <div className="solve-image-pending" aria-hidden="true" />
            )}
            {currentQuestion.note && <div className="solve-note"><strong>Not</strong><p>{currentQuestion.note}</p></div>}
            {currentQuestion.errorType && <div className="solve-note"><strong>Hata nedeni</strong><p>{currentQuestion.errorType}</p></div>}
            {answerVisible && currentQuestion.correctOption && <div className="solve-answer"><span>DOĞRU CEVAP</span><strong>{currentQuestion.correctOption}</strong></div>}
          </div>
          <div className="solve-question-footer">
            {adminToken && solveProgressAvailable ? (
              <div className="solve-answer-actions">
                <button type="button" className="solve-could-not-solve" onClick={getNextQuestion} disabled={solvingUpdate}>Çözemedim</button>
                <button type="button" className="solve-mark-solved" onClick={markSolvedAndContinue} disabled={solvingUpdate}>{solvingUpdate ? 'Kaydediliyor…' : 'Çözdüm ✓'}</button>
              </div>
            ) : (
              <span>{adminToken ? 'Çözüm takibi migration sonrasında açılır.' : 'Yalnızca yönetici çözüm durumunu kaydedebilir.'}</span>
            )}
            <button type="button" className="admin-action-button" onClick={getNextQuestion} disabled={solvingUpdate}>Sonraki soru →</button>
          </div>
        </section>
      ) : (
        <section className="detail-panel empty-state solve-start-panel">
          <span className="solve-start-icon">✦</span>
          <h2>Arşivinden rastgele soru seç</h2>
          <p>Filtrelerini ayarladıktan sonra “Rastgele soru getir” düğmesine bas.</p>
        </section>
      )}
    </section>
  )
}
