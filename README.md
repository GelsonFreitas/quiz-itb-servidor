# Servidor que confirma o Pix — Quiz ITB Learning

Este servidor faz a parte que o link público do Muse não consegue fazer sozinho: confirmar, no servidor, que o Pix de **R$ 5,60** foi aprovado, e só então liberar o resultado do quiz.

## Como funciona

1. O quiz gera um código único por tentativa: `quiz-itb-learning-XXXX`.
2. O quiz pede a este servidor `POST /api/create-preference` com esse código. O servidor cria a cobrança no Mercado Pago com esse código como `external_reference`, só Pix, sem cartão, e com `notification_url` apontando para este servidor.
3. A pessoa paga o Pix no Mercado Pago.
4. O Mercado Pago avisa este servidor em `POST /webhook/mercadopago`.
5. **O aviso sozinho não libera nada.** O servidor busca o pagamento pelo ID direto na API do Mercado Pago e confere: `status = approved`, valor `5.60`, moeda `BRL` e `external_reference` começando com `quiz-itb-learning-`.
6. Se tudo conferir, o servidor marca aquela tentativa como liberada.
7. O quiz pergunta de tempos em tempos `GET /api/status?attempt=quiz-itb-learning-XXXX` e desbloqueia o resultado quando `unlocked: true`.

## Endpoints

- `GET /health` — diz se o servidor está no ar.
- `GET /api/status?attempt=quiz-itb-learning-XXXX` — `{ unlocked: true/false, payment_id }`.
- `POST /api/create-preference` — `{ "attempt": "quiz-itb-learning-XXXX" }` → `{ preference_id, init_point, external_reference }`.
- `POST /webhook/mercadopago` — recebe o aviso do Mercado Pago.

## Implantar (Render, plano gratuito)

1. Suba esta pasta para um repositório no GitHub.
2. No Render, crie um **Web Service** a partir desse repositório, ou use o `render.yaml` desta pasta.
3. Build: `npm install` — Start: `npm start`.
4. Em **Environment**, configure:
   - `MP_ACCESS_TOKEN` = Access Token de **produção** do Mercado Pago (começa com `APP_USR-`). Nunca cole ele aqui no README nem no chat.
   - `PUBLIC_BASE_URL` = endereço público do serviço no Render, sem barra no fim. Ex.: `https://quiz-itb-api.onrender.com`
   - `PUBLIC_QUIZ_URL` = link público do quiz. Ex.: `https://museitb2026.com`
5. Depois de implantado, teste `GET /health` no endereço do Render.
6. Faça um pagamento de teste de R$ 5,60 e confira `GET /api/status?attempt=...` — deve virar `unlocked: true` depois da aprovação.

## Atenção

- O arquivo `data/unlocks.json` guarda as liberações no disco do servidor. No plano gratuito do Render o disco pode ser apagado quando o serviço reinicia. Para o lançamento, use um banco de dados (PostgreSQL no Render, por exemplo) no lugar desse arquivo.
- No Mercado Pago, complete o endereço pendente da conta de vendedor (`address_pending` visto em 06/12/2026) antes de contar com o recebimento.
- O Access Token é uma chave privada, como senha de banco: só vai nas variáveis de ambiente da hospedagem, nunca no código, nunca no chat, nunca na página do quiz.

## Testar localmente

```bash
npm install
MP_ACCESS_TOKEN=APP_USR-... PUBLIC_BASE_URL=http://localhost:3000 PUBLIC_QUIZ_URL=https://exemplo.com npm start
curl http://localhost:3000/health
curl "http://localhost:3000/api/status?attempt=quiz-itb-learning-teste"
```
