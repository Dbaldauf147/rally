import { useLayoutEffect, useRef, useState } from 'react';
import { COUNTRIES, OTHER_CODE, digitsOf, formatNational, joinPhone, splitPhone } from '../lib/phoneFormat';
import styles from './FriendsPage.module.css';

/* A phone number: its country code, and the number formatted as it's typed.
   Reads `value` once, when it appears — give it a `key` to start over with
   another person's. Showing a number tidied doesn't save it: onChange is only
   called for an edit. */
export function PhoneField({ value, onChange, autoFocus }) {
  const [phone, setPhone] = useState(() => splitPhone(value));
  const input = useRef(null);
  // How many digits the cursor should sit after once the text is reformatted.
  const caret = useRef(null);

  useLayoutEffect(() => {
    const el = input.current;
    if (caret.current == null || !el) return;
    let left = caret.current;
    let at = 0;
    while (left > 0 && at < el.value.length) { if (/\d/.test(el.value[at])) left -= 1; at += 1; }
    caret.current = null;
    el.setSelectionRange(at, at);
  }, [phone]);

  function update(next) {
    setPhone(next);
    onChange(joinPhone(next.code, next.text));
  }

  function type(e) {
    const text = e.target.value;
    // A number with its own country code, typed or pasted, picks the country.
    if (text.trim().startsWith('+')) { update(splitPhone(text)); return; }
    if (phone.code === OTHER_CODE) {
      update(text ? { code: OTHER_CODE, text } : splitPhone(''));
      return;
    }
    // An extension can't be formatted: keep it as typed.
    if (/[a-z#*,;]/i.test(text)) { update({ code: OTHER_CODE, text: joinPhone(phone.code, text) }); return; }
    const formatted = formatNational(phone.code, text);
    const at = e.target.selectionStart ?? text.length;
    const dropped = digitsOf(text).length - digitsOf(formatted).length; // a leading 0 or 1
    // In the middle of the number, or it goes to the end by itself.
    caret.current = at < text.length ? Math.max(0, digitsOf(text.slice(0, at)).length - dropped) : null;
    update({ code: phone.code, text: formatted });
  }

  function pickCountry(e) {
    const code = e.target.value;
    update({ code, text: code === OTHER_CODE ? joinPhone(phone.code, phone.text) : formatNational(code, phone.text) });
  }

  return (
    <div className={styles.phoneField}>
      <select className={styles.input} value={phone.code} onChange={pickCountry} aria-label="Country code">
        {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{`+${c.code} ${c.name}`}</option>)}
        <option value={OTHER_CODE}>Other</option>
      </select>
      <input
        ref={input}
        className={styles.input}
        type="tel"
        value={phone.text}
        onChange={type}
        placeholder={phone.code === '1' ? '(555) 123-4567' : phone.code === OTHER_CODE ? '+ country code and number' : 'Number'}
        aria-label="Phone"
        autoComplete="off"
        autoFocus={autoFocus}
      />
    </div>
  );
}
