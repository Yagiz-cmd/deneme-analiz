import { useEffect, useState } from 'react'
import { supabase } from './lib/supabaseClient'
import { formatBytes } from './backup-archive'

const IMAGE_BUCKET = 'da-question-images'
const CONFIRMATION_PHRASE = 'GÖRSELLERİ SİL'

function localDateStartIso(value) {
  return new Date(`${value}T00:00:00`).toISOString()
}

function localDateEndExclusiveIso(value) {
  const date = new Date(`${value}T00:00:00`)
  date.setDate(date.getDate() + 1)
  return date.toISOString()
}

function dateOnly(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function publicUrl(storagePath) {
  const { data } = supabase.storage.from(IMAGE_BUCKET).getPublicUrl(storagePath)
  return data?.publicUrl || ''
}

function cleanupErrorMessage(error, fallback) {
  const message = error?.message || fallback
  if (message.toLocaleLowerCase('tr-TR').includes('bilinmeyen yönetici işlemi')) {
    return 'Supabase üzerindeki admin-api eski sürüm. Proje klasöründe npx supabase functions deploy admin-api komutuyla güncel fonksiyonu yayınlamalısın.'
  }
  return message
}

export default function ImageCleanupPanel({ adminToken, callAdminFunction }) {
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [preview, setPreview] = useState(null)
  const [previewFor, setPreviewFor] = useState('')
  const [loading, setLoading] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const requestPreview = async (from = dateFrom, to = dateTo) => {
    if (!adminToken) return
    if (from && to && from > to) {
      setError('Başlangıç tarihi bitiş tarihinden sonra olamaz.')
      return
    }
    setLoading(true)
    setError('')
    setNotice('')
    try {
      const payload = from && to ? {
        start_at: localDateStartIso(from),
        end_at: localDateEndExclusiveIso(to),
      } : {}
      const result = await callAdminFunction('preview_question_image_cleanup', payload, adminToken)
      setPreview({
        ...result,
        images: (result.sample || []).map((item) => ({ ...item, topic_name: item.question?.topic_name || '', question_number: item.question?.question_number || null, url: publicUrl(item.storage_path) })),
      })
      setPreviewFor(`${from}|${to}`)
    } catch (previewError) {
      setError(cleanupErrorMessage(previewError, 'Görsel aralığı okunamadı.'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    const loadOverview = async () => {
      if (!adminToken) return
      setLoading(true)
      setError('')
      try {
        const result = await callAdminFunction('preview_question_image_cleanup', {}, adminToken)
        if (!active) return
        const firstDate = dateOnly(result.min_created_at)
        const lastDate = dateOnly(result.max_created_at)
        setDateFrom(firstDate)
        setDateTo(lastDate)
        setPreview({
          ...result,
          images: (result.sample || []).map((item) => ({ ...item, topic_name: item.question?.topic_name || '', question_number: item.question?.question_number || null, url: publicUrl(item.storage_path) })),
        })
        setPreviewFor(`${firstDate}|${lastDate}`)
      } catch (loadError) {
        if (active) setError(cleanupErrorMessage(loadError, 'Görsel tarih aralığı okunamadı.'))
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadOverview()
    return () => { active = false }
  }, [adminToken, callAdminFunction])

  const handleDelete = async () => {
    if (!adminToken || deleting || !preview || !preview.count || previewFor !== `${dateFrom}|${dateTo}`) return
    const confirmText = window.prompt(
      `${dateFrom} – ${dateTo} aralığında ${preview.count} fotoğraf silinecek. Yalnızca Storage fotoğrafları ve da_question_images kayıtları silinir. Deneme, soru, konu ve cevap bilgileri korunur. Devam etmek için ${CONFIRMATION_PHRASE} yaz.`,
    )
    if (confirmText !== CONFIRMATION_PHRASE) return

    setDeleting(true)
    setError('')
    setNotice('')
    try {
      const result = await callAdminFunction('delete_question_images_by_upload_date', {
        start_at: localDateStartIso(dateFrom),
        end_at: localDateEndExclusiveIso(dateTo),
        expected_count: preview.count,
        confirmation: confirmText,
      }, adminToken)
      setNotice(`${result.deleted_images || 0} fotoğraf silindi. Deneme, soru, konu ve tekrar listesi kayıtları korundu.`)
      await requestPreview(dateFrom, dateTo)
    } catch (deleteError) {
      setError(cleanupErrorMessage(deleteError, 'Fotoğraflar silinemedi. Sayım değişmiş olabilir; aralığı yeniden görüntüle.'))
      await requestPreview(dateFrom, dateTo)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <section className="detail-panel image-cleanup-panel">
      <div className="backup-panel-heading">
        <div>
          <span className="section-kicker">YALNIZCA FOTOĞRAF TEMİZLİĞİ</span>
          <h2>Yüklenme tarihine göre görsel sil</h2>
        </div>
        <span className="backup-file-badge">ÖN İZLEME</span>
      </div>
      <p>Takvim aralığı fotoğrafın Supabase'e yüklendiği <b>created_at</b> tarihine göre çalışır. Denemeye bağlı veya bağımsız tüm soruların fotoğrafları kapsanır; soru, deneme, konu ve cevap kayıtlarına dokunulmaz.</p>

      <div className="image-cleanup-controls">
        <label className="form-field"><span>Başlangıç tarihi</span><input type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} /></label>
        <label className="form-field"><span>Bitiş tarihi</span><input type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} /></label>
        <button type="button" className="monthly-secondary-button" onClick={() => requestPreview()} disabled={loading || !dateFrom || !dateTo}>Bu aralığı görüntüle</button>
      </div>

      {error && <div className="backup-alert error" role="alert">{error}</div>}
      {notice && <div className="backup-alert success" role="status">{notice}</div>}

      <div className="image-cleanup-summary">
        <div><span>Seçilen aralıktaki fotoğraf</span><strong>{loading ? '…' : (preview?.count ?? 0)}</strong></div>
        <div><span>Örnek görsellerin gösterimi</span><strong>{loading ? '…' : `${preview?.images?.length || 0} / ${preview?.count || 0}`}</strong></div>
        <div><span>Yükleme tarihi aralığı</span><strong>{preview?.min_created_at && preview?.max_created_at ? `${new Date(preview.min_created_at).toLocaleDateString('tr-TR')} – ${new Date(preview.max_created_at).toLocaleDateString('tr-TR')}` : '—'}</strong></div>
      </div>

      {preview?.images?.length > 0 && (
        <div className="image-cleanup-grid">
          {preview.images.map((item) => (
            <a key={item.id} href={item.url} target="_blank" rel="noreferrer" className="image-cleanup-card">
              <img src={item.url} alt={item.original_name || 'Soru fotoğrafı'} loading="lazy" />
              <span>{item.original_name || 'İsimsiz fotoğraf'}</span>
              <small>{new Date(item.created_at).toLocaleString('tr-TR')} · {formatBytes(item.size_bytes || 0)}</small>
              {item.topic_name && <small>{item.topic_name}{item.question_number ? ` · Soru ${item.question_number}` : ''}</small>}
            </a>
          ))}
        </div>
      )}

      {preview?.count > (preview?.images?.length || 0) && <p className="backup-footnote">Görsel yoğunluğunu korumak için ilk {preview.images.length} kayıt örnek olarak gösteriliyor; sayım tüm aralık için tamdır.</p>}
      {!loading && preview?.count === 0 && <div className="empty-state">Seçilen yüklenme tarihi aralığında fotoğraf bulunmuyor.</div>}

      <div className="image-cleanup-footer">
        <span>{previewFor === `${dateFrom}|${dateTo}` ? 'Silme öncesinde sunucu sayımı tekrar kontrol edilir. Ön izleme sayısı değişirse işlem reddedilir.' : 'Tarih aralığını değiştirdin. Silme düğmesini açmak için bu aralığı yeniden görüntüle.'}</span>
        <button type="button" className="monthly-danger-button" onClick={handleDelete} disabled={loading || deleting || !preview?.count || !dateFrom || !dateTo || previewFor !== `${dateFrom}|${dateTo}`}>
          {deleting ? 'Fotoğraflar siliniyor…' : `${preview?.count || 0} fotoğrafı sil`}
        </button>
      </div>
    </section>
  )
}
