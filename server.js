// Servidor de confirmação do Pix — Quiz ITB Learning
// R$ 5,60, só Pix, sem cartão.
// Fluxo (Pix direto, sem login no Mercado Pago): quiz gera
// attempt=quiz-itb-learning-XXXX, chama POST /api/create-pix com esse
// attempt e o e-mail de quem faz o quiz; o servidor cria o Pix no
// Mercado Pago e devolve QR Code + Pix copia e cola para a página mostrar.
// A pessoa paga no app do banco dela, sem abrir checkout nem fazer login.
// O Mercado Pago avisa este servidor em /webhook/mercadopago, o servidor
// confere o pagamento DIRETO na API do Mercado Pago (não confia no aviso
// sozinho) e só marca como liberado se status=approved, valor=5.60,
// moeda=BRL e external_reference for do quiz. O quiz pergunta em
// GET /api/status?attempt=... e desbloqueia quando unlocked=true.
//
// Nunca coloque o Access Token no código. Ele vai em variável de ambiente
// MP_ACCESS_TOKEN na hospedagem. Nunca mostre o token em log ou resposta.
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();

// CORS: a página do quiz (muse.ai) chama este servidor direto do navegador
// do visitante, então o servidor precisa permitir essas chamadas.
// Sem estes cabeçalhos o navegador bloqueia a criação da cobrança e a
// consulta do status, mesmo com o servidor no ar.
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '256kb' }));

const PORT = process.env.PORT || 3000;
const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || '';
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
const PUBLIC_QUIZ_URL = process.env.PUBLIC_QUIZ_URL || '';
const PRICE = 5.6;

const DATA_FILE = path.join(__dirname, 'data', 'unlocks.json');

function loadUnlocks() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}
function saveUnlocks(data) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

app.get('/', (req, res) => {
  res.json({ service: 'quiz-itb-confirmacao-pix', status: 'ok' });
});

app.get('/health', (req, res) => res.json({ ok: true }));

// Quiz pergunta aqui, de tempos em tempos, se já pode liberar.
// Exemplo: GET /api/status?attempt=quiz-itb-learning-e4377ddf
// Se não houver liberação salva, confere DIRETO na API do Mercado Pago
// por external_reference: isso recupera pagamentos cujo webhook se perdeu
// e sobrevive a reinício/redeploy do servidor, que apaga o arquivo local
// de liberações no plano gratuito do Render.
app.get('/api/status', async (req, res) => {
  const attempt = String(req.query.attempt || '');
  if (!attempt.startsWith('quiz-itb-learning-')) {
    return res.status(400).json({ error: 'attempt inválido' });
  }
  const unlocks = loadUnlocks();
  let u = unlocks[attempt];
  if ((!u || u.status !== 'approved') && MP_ACCESS_TOKEN) {
    try {
      const r = await fetch(`https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(attempt)}`, {
        headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` },
      });
      if (r.ok) {
        const data = await r.json();
        const p = (data.results || []).find(
          (x) => x.status === 'approved' && Number(x.transaction_amount) === PRICE && x.currency_id === 'BRL'
        );
        if (p) {
          u = {
            status: 'approved',
            payment_id: String(p.id),
            amount: Number(p.transaction_amount),
            currency: p.currency_id,
            paid_at: p.date_approved || new Date().toISOString(),
          };
          unlocks[attempt] = u;
          saveUnlocks(unlocks);
          console.log('status: liberação recuperada na API', attempt, p.id);
        }
      }
    } catch (e) {
      console.error('status: falha ao conferir na API', String(e));
    }
  }
  res.json({ attempt, unlocked: Boolean(u && u.status === 'approved'), payment_id: u ? u.payment_id : null });
});

// Cria a preferência no Mercado Pago já com notification_url e back_urls.
// Corpo: { "attempt": "quiz-itb-learning-XXXX", "email": "opcional" }
app.post('/api/create-preference', async (req, res) => {
  const attempt = String((req.body && req.body.attempt) || '');
  if (!attempt.startsWith('quiz-itb-learning-')) {
    return res.status(400).json({ error: 'attempt inválido: use quiz-itb-learning-XXXX' });
  }
  if (!MP_ACCESS_TOKEN) return res.status(500).json({ error: 'MP_ACCESS_TOKEN não configurado no servidor' });
  if (!PUBLIC_BASE_URL || !PUBLIC_QUIZ_URL) {
    return res.status(500).json({ error: 'PUBLIC_BASE_URL e PUBLIC_QUIZ_URL não configurados no servidor' });
  }
  const body = {
    items: [{ title: 'Quiz ITB Learning - Resultado do teste de personalidade', quantity: 1, unit_price: PRICE, currency_id: 'BRL' }],
    payment_methods: {
      excluded_payment_types: [{ id: 'credit_card' }, { id: 'debit_card' }, { id: 'ticket' }, { id: 'atm' }],
      installments: 1,
    },
    external_reference: attempt,
    statement_descriptor: 'QUIZ ITB LEARNING',
    back_urls: { success: PUBLIC_QUIZ_URL, pending: PUBLIC_QUIZ_URL, failure: PUBLIC_QUIZ_URL },
    auto_return: 'approved',
    notification_url: `${PUBLIC_BASE_URL}/webhook/mercadopago`,
  };
  try {
    const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: 'Mercado Pago recusou a preferência', detail: data });
    res.json({ preference_id: data.id, init_point: data.init_point, external_reference: attempt });
  } catch (e) {
    res.status(500).json({ error: 'Falha ao falar com o Mercado Pago', detail: String(e) });
  }
});

// Cria um Pix direto no Mercado Pago (sem checkout, sem login do cliente).
// Devolve o QR Code e o Pix copia e cola para a página do quiz mostrar.
// Corpo: { "attempt": "quiz-itb-learning-XXXX", "email": "e-mail de quem faz o quiz" }
// Resposta: { payment_id, qr_code, qr_code_base64, expires_at, external_reference }
// O pagamento fica pending até a pessoa pagar; o webhook confirma depois.
app.post('/api/create-pix', async (req, res) => {
  const attempt = String((req.body && req.body.attempt) || '');
  const email = String((req.body && req.body.email) || '').trim();
  if (!attempt.startsWith('quiz-itb-learning-')) {
    return res.status(400).json({ error: 'attempt inválido: use quiz-itb-learning-XXXX' });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'email válido é obrigatório para gerar o Pix' });
  }
  if (!MP_ACCESS_TOKEN) return res.status(500).json({ error: 'MP_ACCESS_TOKEN não configurado no servidor' });
  const body = {
    transaction_amount: PRICE,
    payment_method_id: 'pix',
    description: 'Quiz ITB Learning - Resultado do teste de personalidade',
    external_reference: attempt,
    payer: { email },
    notification_url: `${PUBLIC_BASE_URL}/webhook/mercadopago`,
  };
  try {
    const r = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'X-Idempotency-Key': attempt,
      },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) return res.status(r.status).json({ error: 'Mercado Pago recusou o Pix', detail: data });
    const td = (data.point_of_interaction && data.point_of_interaction.transaction_data) || {};
    if (!td.qr_code) return res.status(500).json({ error: 'Mercado Pago não devolveu o QR Code do Pix' });
    res.json({
      payment_id: String(data.id),
      qr_code: td.qr_code,
      qr_code_base64: td.qr_code_base64 || null,
      expires_at: data.date_of_expiration || null,
      external_reference: attempt,
    });
  } catch (e) {
    res.status(500).json({ error: 'Falha ao falar com o Mercado Pago', detail: String(e) });
  }
});

// Envia o relatório por e-mail depois do Pix aprovado.
// Corpo: { "attempt": "quiz-itb-learning-XXXX", "email": "...", "report": "texto do relatório" }
// Só envia se a tentativa estiver liberada (unlocked) no servidor.
// Usa a API do SendGrid por HTTPS (https://api.sendgrid.com/v3/mail/send),
// porque o Render bloqueia a saída SMTP do Gmail (portas 587 e 465 deram
// "Connection timeout" em 2026-12-06) e o plano grátis do Resend só deixa
// enviar para o próprio e-mail da conta — para enviar aos clientes seria
// preciso verificar um domínio, e o itbackbone.info já não é válido.
// No SendGrid o remetente é o próprio e-mail da ITB (Single Sender
// Verification, sem domínio): itblearning.contato@gmail.com precisa estar
// verificado como remetente no painel do SendGrid. Precisa da variável
// SENDGRID_API_KEY na hospedagem — nunca a chave no código.
app.post('/api/send-report', async (req, res) => {
  const attempt = String((req.body && req.body.attempt) || '');
  const email = String((req.body && req.body.email) || '').trim();
  const report = String((req.body && req.body.report) || '').slice(0, 50000);
  if (!attempt.startsWith('quiz-itb-learning-')) {
    return res.status(400).json({ error: 'attempt inválido' });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'email válido é obrigatório' });
  }
  if (!report) return res.status(400).json({ error: 'relatório vazio' });
  const unlocks = loadUnlocks();
  if (!unlocks[attempt] || unlocks[attempt].status !== 'approved') {
    return res.status(403).json({ error: 'pagamento ainda não confirmado para esta tentativa' });
  }
  if (!process.env.SENDGRID_API_KEY) {
    return res.status(500).json({ error: 'envio de e-mail não configurado no servidor (SENDGRID_API_KEY)' });
  }
  try {
    const r = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email }] }],
        from: { email: 'itblearning.contato@gmail.com', name: 'ITB Learning' },
        subject: 'Seu relatório — Quiz ITB Learning',
        content: [{ type: 'text/plain', value: `Olá!\n\nAqui está o seu relatório do Quiz ITB Learning.\n\n${report}\n\nObrigado por fazer o teste!\nITB Learning` }],
      }),
    });
    if (!r.ok) {
      const detail = await r.text();
      return res.status(500).json({ error: 'Falha ao enviar o e-mail', detail });
    }
    res.json({ sent: true });
  } catch (e) {
    res.status(500).json({ error: 'Falha ao enviar o e-mail', detail: String(e) });
  }
});

// Webhook do Mercado Pago. O aviso sozinho NÃO libera nada.
// O servidor busca o pagamento pelo ID na API do Mercado Pago e confere tudo.
app.post('/webhook/mercadopago', async (req, res) => {
  // Responde rápido; o Mercado Pago reenvia se demorar.
  res.status(200).json({ received: true });
  try {
    const paymentId = req.body && req.body.data && req.body.data.id;
    const type = req.body && (req.body.type || req.body.action);
    if (!paymentId || (type && !String(type).includes('payment'))) return;
    if (!MP_ACCESS_TOKEN) { console.error('webhook: MP_ACCESS_TOKEN ausente'); return; }

    const r = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` },
    });
    if (!r.ok) { console.error('webhook: pagamento não encontrado na API', paymentId, r.status); return; }
    const p = await r.json();
    const attempt = String(p.external_reference || '');
    const ok =
      p.status === 'approved' &&
      Number(p.transaction_amount) === PRICE &&
      p.currency_id === 'BRL' &&
      attempt.startsWith('quiz-itb-learning-');
    if (!ok) {
      console.log('webhook: pagamento ignorado', { payment_id: paymentId, status: p.status, amount: p.transaction_amount, attempt });
      return;
    }
    const unlocks = loadUnlocks();
    unlocks[attempt] = {
      status: 'approved',
      payment_id: String(paymentId),
      amount: Number(p.transaction_amount),
      currency: p.currency_id,
      paid_at: p.date_approved || new Date().toISOString(),
    };
    saveUnlocks(unlocks);
    console.log('webhook: resultado liberado', attempt, paymentId);
  } catch (e) {
    console.error('webhook: erro', String(e));
  }
});

app.listen(PORT, () => console.log(`Servidor de confirmação do Pix ouvindo na porta ${PORT}`));
