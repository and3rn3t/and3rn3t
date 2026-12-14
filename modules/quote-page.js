/**
 * /quote/: the project form with its ballpark estimate.
 *
 * Without this script the form is a plain POST to Formspree, which comes back to
 * /quote/#request-sent, and the estimate stays at the one the page was generated with. With it:
 *   - the estimate is reworked on every change (modules/utils/quote.js, the same function the
 *     generator used), and its price rides along the bottom of a phone's screen
 *   - the count fields get their minus and plus buttons, and follow the kind of project
 *   - the estimate and the choices in plain words are sent with the form
 *   - the form is sent with fetch, and the outcome is shown in place
 *
 * The numbers come from the page's own data block (#quote-config), written from
 * business-data.json.
 */

import { initThemeManager } from './theme.js';
import { estimate, estimateLine, summarize } from './utils/quote.js';

const SEND_TIMEOUT_MS = 15000;

initThemeManager();

/**
 * @param {HTMLFormElement} form
 * @param {import('./utils/quote.js').Quote & { contact: { phone: string, phoneDisplay: string, email: string } }} quote
 */
function initQuoteForm(form, quote) {
    const byId = id => document.getElementById(id);
    const size = byId('quote-size');
    const { phone, email } = form.elements;
    const status = byId('quote-status');
    const button = byId('quote-submit');
    const label = button.querySelector('.button__label');
    let lastType = null;
    let sending = false;

    /** The form's choices, as the estimate takes them. */
    function readAnswers() {
        const data = new FormData(form);
        const answers = {
            type: data.get('type'),
            size: data.get('size'),
            products: data.get('products'),
            budget: data.get('budget'),
            date: data.get('date'),
        };
        for (const [id, group] of Object.entries(quote.groups)) {
            answers[id] = group.many ? data.getAll(id) : data.get(id);
        }
        return answers;
    }

    /** Text that changes only when it is different, so a live region speaks only for a change. */
    function setText(id, text) {
        const element = byId(id);
        if (element.textContent !== text) element.textContent = text;
    }

    /** A line of a list: what it is, and beside it what it costs when there is a cost. */
    function listItem(text, cost) {
        const item = document.createElement('li');
        if (cost === undefined) {
            item.textContent = text;
            return item;
        }
        const what = document.createElement('span');
        what.textContent = text;
        const amount = document.createElement('span');
        amount.className = 'estimate__cost';
        amount.textContent = cost;
        item.append(what, amount);
        return item;
    }

    function update() {
        const answers = readAnswers();
        const type = quote.types.find(candidate => candidate.id === answers.type) ?? quote.types[0];

        // A different kind of project starts at its own usual size
        if (lastType !== null && lastType !== type.id) {
            size.value = type.size;
            answers.size = type.size;
        }
        lastType = type.id;
        size.min = type.min;
        size.max = type.max;
        setText('quote-size-label', `Number of ${type.unit}`);
        setText('quote-size-help', type.help);

        const result = estimate(quote, answers);
        setText('estimate-price', result.price);
        setText('quote-bar-price', result.price);
        setText('estimate-hours', result.hours);
        setText('estimate-weeks', result.weeks);
        setText('estimate-fine', result.fine);
        byId('estimate-rows').replaceChildren(
            ...result.rows.map(row => listItem(row.label, row.cost)),
            ...(result.rushNote ? [listItem(result.rushNote)] : [])
        );
        byId('estimate-ongoing').replaceChildren(...result.ongoing.map(line => listItem(line)));
        byId('estimate-warning').hidden = !result.overBudget;

        byId('quote-estimate-field').value = estimateLine(result);
        byId('quote-summary-field').value = summarize(quote, answers);
    }

    /** One way to get back to the person is needed: a phone number or an email address. */
    function checkReach() {
        const reachable = phone.value.trim() !== '' || email.value.trim() !== '';
        phone.setCustomValidity(
            reachable ? '' : 'Please add a phone number or an email address, so I can reach you.'
        );
    }

    function setStatus(state, ...content) {
        status.replaceChildren(...content);
        if (state) status.dataset.state = state;
        else delete status.dataset.state;
    }

    function setSending(isSending) {
        sending = isSending;
        // aria-disabled, not disabled: a disabled button drops keyboard focus
        button.setAttribute('aria-busy', String(isSending));
        button.setAttribute('aria-disabled', String(isSending));
        label.textContent = isSending ? 'Sending…' : 'Send my request';
    }

    function fail() {
        const { contact } = quote;
        const call = document.createElement('a');
        call.href = `tel:${contact.phone}`;
        call.textContent = contact.phoneDisplay;
        const write = document.createElement('a');
        write.href = `mailto:${contact.email}`;
        write.textContent = contact.email;
        setStatus(
            'error',
            "Your request couldn't be sent. Please try again, or call ",
            call,
            ' or email ',
            write,
            '.'
        );
    }

    async function send(event) {
        // The browser has already checked the fields: a submit event only fires for a valid form
        event.preventDefault();
        if (sending) return;
        update();
        setStatus('');
        setSending(true);
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                body: new FormData(form),
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
            });
            if (!response.ok) {
                fail();
                return;
            }
            form.reset();
            lastType = null;
            update();
            checkReach();
            setStatus(
                'success',
                "Thanks! Your request was sent. I'll get back to you to set up our free first chat."
            );
        } catch {
            fail();
        } finally {
            setSending(false);
        }
    }

    for (const stepButton of form.querySelectorAll('.stepper__button')) {
        const input = byId(stepButton.getAttribute('aria-controls'));
        stepButton.hidden = false;
        stepButton.addEventListener('click', () => {
            const next = (Number.parseInt(input.value, 10) || 0) + Number(stepButton.dataset.step);
            input.value = Math.min(Number(input.max), Math.max(Number(input.min), next));
            update();
        });
    }

    form.addEventListener('input', () => {
        checkReach();
        update();
    });
    // A count typed past its limits is pulled back in once the field is left
    form.addEventListener('change', event => {
        const field = event.target;
        if (field.type === 'number' && field.value !== '') {
            const value = Number.parseInt(field.value, 10) || Number(field.min);
            field.value = Math.min(Number(field.max), Math.max(Number(field.min), value));
        }
        update();
    });
    form.addEventListener('submit', send);

    checkReach();
    update();
    byId('quote-bar').hidden = false;
}

const quoteForm = document.getElementById('quote-form');
const configBlock = document.getElementById('quote-config');
if (quoteForm && configBlock) initQuoteForm(quoteForm, JSON.parse(configBlock.textContent));
