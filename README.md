# ThinkIac Desktop

O ThinkIac Desktop abre no **dashboard**: Cloud como opção fixa no topo e
perfis locais por baixo — cada perfil é um ambiente local completo (dados,
porta, log e administrador próprios), baseado no perfil `default` do
ThinkIac. Clicar num perfil arranca-o (ou abre-o, se já estiver a correr);
clicar no Cloud abre a janela Cloud. Fechar uma janela de conteúdo volta ao
dashboard; fechar o dashboard sai do aplicativo.

Criar um perfil pede nome, base (`default`) e o administrador (utilizador,
e-mail e senha, mínimo de 12 caracteres). A senha fica guardada com a
criptografia do sistema (`safeStorage`) — nunca em texto simples — e o
admin nasce no primeiro boot do perfil, via `INITIAL_AUTH_*` (o
`provisionInitialAdmin` do auth só cria se ainda não houver admin). No
detalhe de cada perfil vê-se o e-mail do utilizador primário.

O executável Windows x64 inclui o ZIP do runtime local, com `node.exe` e as
dependências. No primeiro arranque de um perfil, o aplicativo verifica o
SHA-256 e extrai o ZIP em `<userData>/profiles/<id>/runtime/<versão>`, e o
runtime instala a geração do perfil (os ~52 pacotes) no primeiro boot. As
próximas aberturas usam essa instalação. Os bancos gerenciados pelo Lógos
ficam em `<userData>/profiles/<id>/data/db`. O ZIP é o mesmo para todos os
perfis; o "download do perfil" é o primeiro boot dele.

A barra da janela vive **fora do conteúdo**: uma faixa de 40px no topo da
janela (seletor de perfil/modo só com ícone, fixar, minimizar, maximizar,
fechar) e a página começa abaixo dela. Em fullscreen ou janela com menos de
720px de largura, a faixa some e aparece o hub flutuante dentro da página,
com fade entre os dois. O atalho `Ctrl+Shift+L` (`⌘⇧L` no macOS) alterna
entre Cloud e o último perfil local; `Ctrl+Shift+D` abre o dashboard. O
modo anterior guarda a página e a sessão enquanto o aplicativo está aberto.

## Redefinir a senha do administrador

O dashboard tem o botão "Redefinir senha" com o contrato pronto
(validação + IPC), mas o runtime atual não expõe troca de senha: não há rota
HTTP (`POST /auth/update-user` só aceita nome, e-mail, username e role) nem
comando CLI (`bin/think.js` só tem `engineer:*`, `start`, `profile:install`
e `profile:update`). O `manageUserCommand` existe e é testado no pacote auth,
mas sem via de invocação externa. Falta expor o comando no ThinkIac/auth
para o Desktop o chamar com o runtime do perfil a correr.

## Integração com views

O preload fornece `window.thinkiacDesktop.mode` e
`window.switchMode(mode?)` para a página principal de uma origem ThinkIac
autorizada. Use `'local'` ou `'cloud'` para pedir um destino explícito. Sem
argumento, a função alterna o modo. O retorno é uma promessa que resolve para
`true` quando o destino está ativo e `false` quando a troca falha ou a
solicitação é recusada.

Em uma view Svelte renderizada pelo Lógos, detecte a ponte em `onMount` e
chame a ação no handler do botão:

```svelte
<script>
  import { onMount } from 'svelte';
  let canOpenLocal = false;

  onMount(() => {
    canOpenLocal = window.thinkiacDesktop?.mode === 'cloud'
      && typeof window.switchMode === 'function';
  });
</script>

{#if canOpenLocal}
  <button on:click={() => window.switchMode?.('local')}>Abrir modo local</button>
{/if}
```

## Desenvolvimento

```bash
npm ci
npm start
```

Em desenvolvimento no Windows x64, o Electron reutiliza uma instalação validada
ou baixa uma release compatível. Para usar um runtime de desenvolvimento já
iniciado, aponte `THINKIAC_DESKTOP_LOCAL_URL` para sua origem HTTP em
`127.0.0.1` com porta explícita. Ele deve responder a `GET /__ready`.

## Windows

O workflow **Build Windows** incorpora uma release compatível, verifica o
checksum e publica `ThinkIac-<versão>-win-x64.exe` em uma pré-release. Em Windows
x64, o mesmo build pode ser executado com:

```bash
npm ci
node scripts/prepare-runtime-bundle.mjs runtime-bundle
npm run build:win
```
