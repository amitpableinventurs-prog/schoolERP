// A printable certificate. Sizes are in container units, so the same markup works
// as a small preview, on screen and on an A4 page.
import { useEffect, useState } from 'react'
import { Award, ShieldCheck } from 'lucide-react'
import QRCode from 'qrcode'
import { fmtDate, verifyUrl } from '../lib/format.js'
import { fileUrl } from '../lib/files.js'

// An image that disappears instead of showing a broken icon (e.g. the desktop app
// has no copy of uploaded files).
function Img({ id, className, alt = '' }) {
  const [failed, setFailed] = useState(false)
  if (!id || failed) return null
  return <img className={className} src={fileUrl(id)} alt={alt} onError={() => setFailed(true)} />
}

// QR code with the verification link, drawn as SVG so it prints sharp.
function VerifyQr({ url }) {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    let live = true
    QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#1a1a1a', light: '#0000' } })
      .then((s) => { if (live) setSvg(s) }, () => {})
    return () => { live = false }
  }, [url])
  // Output of the QR library (only path data), not user content.
  return <div className="cert-qr-code" dangerouslySetInnerHTML={{ __html: svg }} />
}

export function CertificateDoc({ data, preview = false }) {
  const { heading, body, style = 'classic', orientation = 'portrait', signatories = [], serialNo, issuedOn, institute = {}, status, seal, digitalSig, sigKey } = data
  const studentName = data.student?.name
  const paragraphs = String(body || '').split(/\n\s*\n/)
  const initials = (institute.instituteName || 'SC').split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase()
  // Older certificates only have signatory titles.
  const signs = data.signs?.length ? data.signs : signatories.map((title) => ({ title }))
  const real = serialNo && !serialNo.endsWith('XXXXX')
  const [logoFailed, setLogoFailed] = useState(false)
  return (
    <div className={`cert cert-${style} cert-${orientation}`}>
      {!preview && <style>{`@page { size: A4 ${orientation}; margin: 0; }`}</style>}
      <div className="cert-frame">
        <div className="cert-inner">
          <div className="cert-watermark" aria-hidden="true">{initials}</div>
          <div className="cert-top">
            <span>Certificate No. <strong>{serialNo}</strong></span>
            <span>Date: <strong>{fmtDate(issuedOn)}</strong></span>
          </div>
          {institute.logo && !logoFailed
            ? <img className="cert-logo-img" src={fileUrl(institute.logo)} alt="" onError={() => setLogoFailed(true)} />
            : <div className="cert-logo"><Award /></div>}
          <div className="cert-institute">{institute.instituteName}</div>
          {institute.address && <div className="cert-address">{institute.address}</div>}
          <h1 className="cert-heading">{heading}</h1>
          <div className="cert-rule" aria-hidden="true"><span /></div>
          <div className="cert-body">
            {paragraphs.map((p, i) => (
              <p key={i}>
                {p.split('\n').map((line, j) => (
                  line.trim() === studentName
                    ? <span key={j} className="cert-name">{line.trim()}</span>
                    : <span key={j} className="cert-line">{line}</span>
                ))}
              </p>
            ))}
          </div>
          <div className="cert-foot">
            {(real || preview) && (
              <div className="cert-qr">
                {real ? <VerifyQr url={verifyUrl(serialNo)} /> : <div className="cert-qr-code cert-qr-sample" />}
                <span>Scan to verify</span>
              </div>
            )}
            <div className="cert-signs">
              {signs.map((s, i) => (
                <div key={`${s.title}-${i}`}>
                  <div className="cert-sign-art">
                    <Img id={s.image} className="cert-sign-img" alt={`Signature of ${s.name || s.title}`} />
                    {seal && i === signs.length - 1 && <Img id={seal} className="cert-seal" alt="Institute seal" />}
                  </div>
                  <span className="cert-sign-line" />
                  {s.name && <span className="cert-sign-name">{s.name}</span>}
                  <span>{s.title}</span>
                </div>
              ))}
            </div>
          </div>
          {real && <div className="cert-verify">Verify this certificate at {verifyUrl(serialNo)}</div>}
          {digitalSig && (
            <div className="cert-dsig"><ShieldCheck /> Digitally signed by {institute.instituteName || 'the institute'}{sigKey ? ` · Key ${sigKey}` : ''}</div>
          )}
          {status === 'revoked' && <div className="cert-void">REVOKED</div>}
        </div>
      </div>
    </div>
  )
}
