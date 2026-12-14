const byId = (id) => document.getElementById(id);
const search = byId('search');
const topic = byId('topic');
const cost = byId('cost');
const dialog = byId('share-dialog');
const form = byId('submission');
const publish = byId('publish');
const openShare = byId('open-share');
const reset = byId('reset');
const published = byId('published');
const authDialog = byId('auth-dialog');
const accountForm = byId('account-form');
const symbols = {
  'Web Development': ['‹/›', 'code'],
  'Data & Analytics': ['▥', 'data'],
  Cybersecurity: ['◇', 'security'],
  'Cloud Computing': ['☁', 'cloud'],
  Marketing: ['↗', 'marketing'],
  Business: ['◎', 'business'],
  Design: ['✦', 'design']
};
let listings = [];
let state = 'loading';
let user = null;
let certifications = [];
let authMode = 'signin';
let pendingListingId = null;

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const result = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    const error = new Error(result.message || 'The request could not be completed. Please try again.');
    error.status = response.status;
    error.errors = result.errors || {};
    throw error;
  }
  return result;
}

function card(listing) {
  const article = element('article', 'card');
  const top = element('div', 'card-top');
  const [symbol, style] = symbols[listing.topic] || ['✓', 'code'];
  const icon = element('span', 'topic-icon ' + style, symbol);
  icon.setAttribute('aria-hidden', 'true');
  top.append(icon, element('span', 'badge ' + listing.cost.toLowerCase(), listing.cost));
  const meta = element('div', 'card-footer');
  const link = element('a', 'provider-link', 'Visit provider');
  link.href = listing.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', 'Visit provider for ' + listing.title + ' (opens in a new tab)');
  const arrow = element('span', '', '↗');
  arrow.setAttribute('aria-hidden', 'true');
  link.append(arrow);
  const actions = element('div', 'card-actions');
  const saved = certifications.find((item) => item.id === listing.id);
  const save = element('button', 'save-button', saved?.status === 'earned' ? 'Earned' : saved ? 'Saved for later' : 'Save for later');
  save.type = 'button';
  save.disabled = Boolean(saved);
  save.addEventListener('click', () => saveListing(listing, save));
  actions.append(save);
  meta.append(element('span', 'topic-label', listing.topic), link, actions);
  article.append(top, element('h3', '', listing.title), element('p', 'provider', listing.provider), element('p', 'description', listing.description), meta);
  return article;
}

function render() {
  const words = search.value.toLowerCase().trim().split(/\s+/);
  const matches = listings.filter((listing) => {
    const text = [listing.title, listing.provider, listing.topic, listing.description].join(' ').toLowerCase();
    return words.every((word) => text.includes(word))
      && (!topic.value || listing.topic === topic.value)
      && (!cost.value || listing.cost === cost.value);
  });
  byId('cards').replaceChildren(...(state === 'ready' ? matches.map(card) : []));
  byId('count').textContent = state === 'ready'
    ? `${matches.length} certification${matches.length === 1 ? '' : 's'} found`
    : state === 'error' ? 'Directory unavailable' : 'Loading certifications…';
  byId('sort-label').hidden = state !== 'ready' || !matches.length;
  byId('empty').hidden = state === 'loading' || (state === 'ready' && matches.length > 0);
  if (state === 'error') {
    byId('empty-title').textContent = 'Could not load certifications';
    byId('empty-copy').textContent = 'Check your connection and try again.';
    reset.textContent = 'Try again';
  } else {
    byId('empty-title').textContent = 'No certifications match';
    byId('empty-copy').textContent = 'Try a different keyword or clear your filters.';
    reset.textContent = 'Clear search and filters';
  }
}

function syncAccountUi() {
  byId('open-auth').hidden = Boolean(user);
  byId('open-dashboard').hidden = !user;
  byId('signout').hidden = !user;
  byId('dashboard').hidden = !user;
  if (user) {
    byId('dashboard-account').textContent = user.email;
    renderDashboard();
  } else {
    certifications = [];
    byId('saved-list').replaceChildren();
    byId('earned-list').replaceChildren();
  }
  render();
}

function showDashboardMessage(message = '', error = false) {
  const note = byId('dashboard-message');
  note.hidden = !message;
  note.textContent = message;
  note.classList.toggle('notice-error', error);
}

function providerLink(item) {
  const link = element('a', 'provider-link', 'Visit provider ↗');
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-label', 'Visit provider for ' + item.title + ' (opens in a new tab)');
  return link;
}

function dashboardItem(item, earned) {
  const article = element('article', 'personal-card');
  const heading = element('div', 'personal-card-heading');
  heading.append(element('div', '', item.provider), providerLink(item));
  article.append(heading, element('h4', '', item.title), element('p', 'topic-label', item.topic));
  if (earned) {
    const credentialForm = element('div', 'credential-editor');
    const label = element('label', '', 'Certificate or badge URL (optional)');
    const input = element('input');
    input.type = 'url';
    input.maxLength = 2048;
    input.placeholder = 'https://';
    input.value = item.credential_url || '';
    input.setAttribute('aria-label', 'Certificate or badge URL for ' + item.title);
    const error = element('small', 'error');
    const save = element('button', 'button secondary', 'Save link');
    save.type = 'button';
    save.addEventListener('click', async () => {
      error.textContent = '';
      save.disabled = true;
      try {
        await api(`/api/earned/${item.id}`, {
          method: 'PUT',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({credentialUrl: input.value.trim()})
        });
        showDashboardMessage('Credential link updated.');
        await loadDashboard();
      } catch (reason) {
        error.textContent = reason.errors.credentialUrl || reason.message;
      } finally {
        save.disabled = false;
      }
    });
    label.append(input);
    credentialForm.append(label, error, save);
    if (item.credential_url) {
      const credential = element('a', 'credential-link', 'Open certificate or badge ↗');
      credential.href = item.credential_url;
      credential.target = '_blank';
      credential.rel = 'noopener noreferrer';
      credential.setAttribute('aria-label', 'Open certificate or badge for ' + item.title + ' in a new tab');
      article.append(credential);
    }
    article.append(element('p', 'self-reported', 'Earned status is self-reported.'), credentialForm);
  } else {
    const actions = element('div', 'personal-actions');
    const earnedButton = element('button', 'button primary', 'Mark as earned');
    earnedButton.type = 'button';
    earnedButton.addEventListener('click', async () => {
      earnedButton.disabled = true;
      try {
        await api(`/api/earned/${item.id}`, {method: 'POST'});
        showDashboardMessage(`${item.title} moved to Earned.`);
        await loadDashboard();
      } catch (reason) {
        showDashboardMessage(reason.message, true);
      } finally {
        earnedButton.disabled = false;
      }
    });
    const remove = element('button', 'button secondary', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await api(`/api/saved/${item.id}`, {method: 'DELETE'});
        showDashboardMessage(`${item.title} removed from Saved for later.`);
        await loadDashboard();
      } catch (reason) {
        showDashboardMessage(reason.message, true);
      } finally {
        remove.disabled = false;
      }
    });
    actions.append(earnedButton, remove);
    article.append(actions);
  }
  return article;
}

function renderDashboard() {
  const saved = certifications.filter((item) => item.status === 'saved');
  const earned = certifications.filter((item) => item.status === 'earned');
  byId('saved-list').replaceChildren(...saved.map((item) => dashboardItem(item, false)));
  byId('earned-list').replaceChildren(...earned.map((item) => dashboardItem(item, true)));
  byId('saved-empty').hidden = saved.length > 0;
  byId('earned-empty').hidden = earned.length > 0;
}

async function loadDashboard() {
  if (!user) return;
  try {
    const data = await api('/api/dashboard');
    certifications = data.certifications;
    renderDashboard();
    render();
  } catch (error) {
    if (error.status === 401) {
      user = null;
      syncAccountUi();
    } else {
      showDashboardMessage(error.message, true);
    }
  }
}

async function loadAccount() {
  try {
    const data = await api('/api/me');
    user = data.user;
    syncAccountUi();
    if (user) await loadDashboard();
  } catch {
    user = null;
    syncAccountUi();
    const notice = byId('account-notice');
    notice.textContent = 'Could not verify sign-in status. Refresh the page to try again.';
    notice.hidden = false;
  }
}

async function load() {
  state = 'loading';
  render();
  try {
    const data = await api('/api/listings');
    listings = data.listings;
    for (const select of [topic, form.elements.topic]) {
      const previous = select.value;
      select.length = 1;
      for (const name of data.topics) select.add(new Option(name, name));
      select.value = previous;
    }
    state = 'ready';
  } catch {
    state = 'error';
  }
  openShare.disabled = state !== 'ready';
  render();
}

function clearFilters() {
  search.value = topic.value = cost.value = '';
}

function showErrors(errors = {}) {
  for (const field of form.querySelectorAll('[name]')) {
    byId(field.name + '-error').textContent = errors[field.name] || '';
    if (errors[field.name]) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }
  form.querySelector('[aria-invalid]')?.focus();
}

function setAuthMode(mode) {
  authMode = mode;
  const register = mode === 'register';
  byId('auth-title').textContent = register ? 'Create your account' : 'Sign in';
  byId('auth-intro').textContent = register
    ? 'Create an account to save certifications and track your progress.'
    : 'Sign in to save certifications and track your progress.';
  byId('account-submit').textContent = register ? 'Create account' : 'Sign in';
  byId('auth-switch-copy').textContent = register ? 'Already have an account?' : 'New to CertPath?';
  byId('auth-switch').textContent = register ? 'Sign in' : 'Create an account';
  byId('password-hint').hidden = !register;
  accountForm.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  byId('account-error').hidden = true;
  for (const id of ['email-error', 'password-error']) byId(id).textContent = '';
}

function openAuth(mode = 'signin') {
  setAuthMode(mode);
  if (!authDialog.open) authDialog.showModal();
  accountForm.elements.email.focus();
}

async function saveListing(listing, button) {
  if (!user) {
    pendingListingId = listing.id;
    openAuth('signin');
    byId('account-error').textContent = 'Sign in or create an account to save this certification.';
    byId('account-error').hidden = false;
    return;
  }
  if (button) button.disabled = true;
  try {
    await api('/api/saved', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({listingId: listing.id})
    });
    showDashboardMessage(`${listing.title} saved for later.`);
    await loadDashboard();
  } catch (error) {
    showDashboardMessage(error.message, true);
    if (button) button.disabled = false;
  }
}

search.addEventListener('input', render);
topic.addEventListener('change', render);
cost.addEventListener('change', render);
reset.addEventListener('click', () => {
  if (state === 'error') return load();
  clearFilters();
  render();
  search.focus();
});
openShare.addEventListener('click', () => dialog.showModal());
byId('close-share').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => {
  if (publish.disabled) event.preventDefault();
});
byId('open-auth').addEventListener('click', () => openAuth());
byId('close-auth').addEventListener('click', () => authDialog.close());
byId('auth-switch').addEventListener('click', () => setAuthMode(authMode === 'signin' ? 'register' : 'signin'));
byId('open-dashboard').addEventListener('click', () => {
  byId('dashboard').scrollIntoView({behavior: 'smooth', block: 'start'});
});

byId('signout').addEventListener('click', async () => {
  const button = byId('signout');
  button.disabled = true;
  try {
    await api('/api/auth/signout', {method: 'POST'});
    user = null;
    certifications = [];
    pendingListingId = null;
    showDashboardMessage('');
    syncAccountUi();
  } catch (error) {
    showDashboardMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});

accountForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = byId('account-submit');
  const errorBox = byId('account-error');
  errorBox.hidden = true;
  for (const id of ['email-error', 'password-error']) byId(id).textContent = '';
  button.disabled = true;
  button.textContent = authMode === 'register' ? 'Creating account…' : 'Signing in…';
  try {
    const result = await api(`/api/auth/${authMode}`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.fromEntries(new FormData(accountForm)))
    });
    user = result.user;
    accountForm.reset();
    authDialog.close();
    syncAccountUi();
    await loadDashboard();
    if (pendingListingId !== null) {
      const listing = listings.find((item) => item.id === pendingListingId);
      pendingListingId = null;
      if (listing) await saveListing(listing);
    }
  } catch (error) {
    for (const [field, message] of Object.entries(error.errors)) {
      const target = byId(field + '-error');
      if (target) target.textContent = message;
    }
    if (!Object.keys(error.errors).length) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    }
  } finally {
    button.disabled = false;
    button.textContent = authMode === 'register' ? 'Create account' : 'Sign in';
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (publish.disabled) return;
  const formError = byId('form-error');
  formError.hidden = true;
  showErrors();
  publish.disabled = byId('close-share').disabled = true;
  publish.textContent = 'Publishing…';
  try {
    const result = await api('/api/listings', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    listings.unshift(result);
    form.reset();
    dialog.close();
    clearFilters();
    published.hidden = false;
    published.textContent = `Your listing, “${result.title},” was published.`;
    render();
    published.scrollIntoView({block: 'nearest'});
  } catch (error) {
    if (Object.keys(error.errors).length) showErrors(error.errors);
    else {
      formError.textContent = error.message || 'Could not publish. Please try again.';
      formError.hidden = false;
    }
  } finally {
    publish.disabled = byId('close-share').disabled = false;
    publish.textContent = 'Publish listing ↗';
  }
});

openShare.disabled = true;
load();
loadAccount();
