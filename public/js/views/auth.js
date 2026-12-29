// Sign-in and first-run setup screens.
import { api } from '../api.js';
import { h, icon } from '../ui.js';

function authShell(title, subtitle, form) {
  return h('div', { class: 'auth' },
    h('div', { class: 'auth-card' },
      h('div', { class: 'auth-brand' }, h('span', { class: 'brand-mark' }, icon('zap')), h('strong', {}, 'BizPilot')),
      h('h1', {}, title),
      h('p', { class: 'muted' }, subtitle),
      form),
    h('p', { class: 'auth-foot muted' }, 'Customers, invoicing, stock, people and automation in one place.'));
}

function field(labelText, attrs) {
  const id = `auth-${attrs.name}`;
  return h('div', { class: 'field' }, h('label', { for: id }, labelText), h('input', { id, required: true, ...attrs }));
}

export function loginView(onSuccess) {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'auth-form' },
    error,
    field('Email', { name: 'email', type: 'email', autocomplete: 'username' }),
    field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' }),
    submit);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      const res = await api.post('/api/auth/login', { email: form.email.value, password: form.password.value });
      onSuccess(res.user, res.company);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  return authShell('Welcome back', 'Sign in to run your business.', form);
}

export function setupView(onSuccess) {
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create workspace');
  const currencies = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'CNY', 'INR', 'SGD', 'HKD', 'ZAR', 'BRL', 'MXN', 'AED', 'SEK', 'NOK', 'DKK'];
  const form = h('form', { class: 'auth-form' },
    error,
    field('Company name', { name: 'company_name', autocomplete: 'organization' }),
    h('div', { class: 'field' }, h('label', { for: 'auth-currency' }, 'Currency'),
      h('select', { id: 'auth-currency', name: 'currency', value: 'USD' }, currencies.map(c => h('option', { value: c }, c)))),
    field('Your name', { name: 'name', autocomplete: 'name' }),
    field('Email', { name: 'email', type: 'email', autocomplete: 'email' }),
    field('Password (8+ characters)', { name: 'password', type: 'password', minlength: '8', autocomplete: 'new-password' }),
    submit);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      const res = await api.post('/api/auth/setup', data);
      onSuccess(res.user, res.company);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
  return authShell('Set up your company', 'Create the admin account. You can invite your team afterwards.', form);
}
