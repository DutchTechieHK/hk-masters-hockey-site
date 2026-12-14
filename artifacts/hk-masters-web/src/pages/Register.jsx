import { useEffect, useMemo, useRef, useState } from "react";
import content from "../content/register.json";
import RichText from "../components/RichText";
import { usePageTexts } from "../utils/pageTexts";
import { API_BASE } from "../utils/api";
import {
  NOT_PLAYING, OTHER_CLUB, ageOn, emptyRegistration, fieldErrorsFromApi, formatHkd,
  registrationPayload, toggleOption, validateRegistration,
} from "../utils/registerForm";

// Public registration form. Not linked from the menu yet: reachable by
// direct link only while it is tested next to the Notion form.

const inputClass =
  "w-full border-2 border-gray-300 rounded-xl px-4 py-3 text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-[#1E3A6E]/30 focus:border-[#1E3A6E]/60 transition-colors duration-150";

function Field({ id, label, required, hint, error, children }) {
  return (
    <div data-field={id}>
      <label htmlFor={id} className="block text-sm font-semibold text-gray-700 mb-1.5">
        {label} {required ? <span className="text-red-500">*</span> : <span className="font-normal text-gray-400">(optional)</span>}
      </label>
      {hint && <p className="-mt-1 mb-2 text-xs text-gray-500">{hint}</p>}
      {children}
      {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-sm text-red-600">{error}</p>}
    </div>
  );
}

function ChoiceGroup({ id, label, required, hint, error, children }) {
  return (
    <fieldset data-field={id} aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="block text-sm font-semibold text-gray-700 mb-1.5">
        {label} {required ? <span className="text-red-500">*</span> : <span className="font-normal text-gray-400">(optional)</span>}
      </legend>
      {hint && <p className="-mt-1 mb-2 text-xs text-gray-500">{hint}</p>}
      <div className="flex flex-wrap gap-2">{children}</div>
      {error && <p id={`${id}-error`} role="alert" className="mt-1.5 text-sm text-red-600">{error}</p>}
    </fieldset>
  );
}

function Chip({ type = "checkbox", name, checked, onChange, children, testId }) {
  return (
    <label
      className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border-2 px-4 py-2 text-sm font-medium transition-colors ${
        checked ? "border-[#1E3A6E] bg-[#EEF4FB] text-[#1E3A6E]" : "border-gray-300 bg-white text-gray-700 hover:border-gray-400"
      } has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#1E3A6E]/40`}
    >
      <input type={type} name={name} checked={checked} onChange={onChange} className="sr-only" data-testid={testId} />
      <span aria-hidden="true" className={`flex h-4 w-4 items-center justify-center ${type === "radio" ? "rounded-full" : "rounded"} border-2 ${checked ? "border-[#1E3A6E] bg-[#1E3A6E]" : "border-gray-400"}`}>
        {checked && <span className={`h-1.5 w-1.5 ${type === "radio" ? "rounded-full" : "rounded-sm"} bg-white`} />}
      </span>
      {children}
    </label>
  );
}

function SectionTitle({ children }) {
  return <h2 className="text-lg font-bold text-[#1E3A6E] border-b border-gray-200 pb-2 pt-4">{children}</h2>;
}

export default function Register() {
  const t = usePageTexts("register", content);
  const contact = usePageTexts("contact", { email: "play@hkmastershockey.com" });
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState(false);
  const [form, setForm] = useState(emptyRegistration);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const topRef = useRef(null);

  // Hidden page for now: keep it out of search engines.
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE}/api/registrations/options`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("options"))))
      .then((data) => { if (alive) setOptions(data); })
      .catch(() => { if (alive) setOptionsError(true); });
    return () => { alive = false; };
  }, []);

  const age = useMemo(() => ageOn(form.dateOfBirth), [form.dateOfBirth]);
  const minAge = options?.mastersMinimumAge ?? 35;

  const set = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (errors[key] || (key === "club" && errors.clubId) || (key === "clubOtherName" && errors.clubId)) {
      setErrors((e) => {
        const next = { ...e };
        delete next[key];
        if (key === "club" || key === "clubOtherName") delete next.clubId;
        return next;
      });
    }
  };
  const toggle = (key, value, exclusive) => set(key, toggleOption(form[key], value, exclusive));

  const focusFirstError = (found) => {
    const first = Object.keys(found)[0];
    if (!first) return;
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-field="${first}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.querySelector("input, select, textarea")?.focus({ preventScroll: true });
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError("");
    const found = validateRegistration(form);
    setErrors(found);
    if (Object.keys(found).length) {
      setFormError("Please check the highlighted questions.");
      focusFirstError(found);
      return;
    }
    setSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/registrations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(registrationPayload(form)),
      });
      if (res.ok) {
        setSent(true);
        topRef.current?.scrollIntoView({ behavior: "smooth" });
        return;
      }
      const data = await res.json().catch(() => ({}));
      const apiErrors = fieldErrorsFromApi(data);
      setErrors(apiErrors);
      setFormError(
        res.status === 429
          ? "Too many attempts from this device. Please wait a while and try again."
          : data.error || "Something went wrong. Please try again.",
      );
      focusFirstError(apiErrors);
    } catch {
      setFormError("We couldn't send your registration. Please check your connection and try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div ref={topRef}>
      <div className="bg-[#1E3A6E] text-white py-16">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
          {t.header_badge && (
            <span className="mb-4 inline-block rounded-full bg-[#DE2910] px-3 py-1 text-xs font-bold uppercase tracking-wide text-white">
              {t.header_badge}
            </span>
          )}
          <h1 className="text-4xl font-extrabold mb-3">{t.header_title}</h1>
          <p className="text-[#BFD9F5] text-lg">{t.header_subtitle}</p>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        {sent ? (
          <div className="bg-[#EEF4FB] border border-[#BFD9F5] rounded-xl p-8 text-center" data-testid="register-thanks">
            <div className="w-12 h-12 bg-[#1E3A6E] rounded-full flex items-center justify-center mx-auto mb-3">
              <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-gray-900 mb-2">{t.thanks_heading}</h2>
            <RichText content={t.thanks_text} className="text-gray-600" />
          </div>
        ) : optionsError ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-red-800" role="alert">
            The registration form can't load right now. Please try again later, or email us at{" "}
            <a href={`mailto:${contact.email}`} className="underline">{contact.email}</a>.
          </div>
        ) : !options ? (
          <p className="text-gray-500" aria-live="polite">Loading the form…</p>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-5" data-testid="register-form">
            <RichText content={t.intro} className="text-gray-700 leading-relaxed" />

            <SectionTitle>About you</SectionTitle>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field id="firstName" label="First name" required error={errors.firstName}>
                <input id="firstName" autoComplete="given-name" className={inputClass} value={form.firstName}
                  aria-invalid={!!errors.firstName} onChange={(e) => set("firstName", e.target.value)} />
              </Field>
              <Field id="lastName" label="Last name" required error={errors.lastName}>
                <input id="lastName" autoComplete="family-name" className={inputClass} value={form.lastName}
                  aria-invalid={!!errors.lastName} onChange={(e) => set("lastName", e.target.value)} />
              </Field>
              <Field id="email" label="Email" required error={errors.email}>
                <input id="email" type="email" autoComplete="email" className={inputClass} value={form.email}
                  aria-invalid={!!errors.email} onChange={(e) => set("email", e.target.value)} />
              </Field>
              <Field id="phone" label="WhatsApp / phone" required error={errors.phone}>
                <input id="phone" type="tel" autoComplete="tel" placeholder="+852" className={inputClass} value={form.phone}
                  aria-invalid={!!errors.phone} onChange={(e) => set("phone", e.target.value)} />
              </Field>
            </div>

            <ChoiceGroup id="membershipSection" label="I want to play in" required error={errors.membershipSection}>
              <Chip type="radio" name="section" checked={form.membershipSection === "women"} onChange={() => set("membershipSection", "women")} testId="section-women">Ladies Masters</Chip>
              <Chip type="radio" name="section" checked={form.membershipSection === "men"} onChange={() => set("membershipSection", "men")} testId="section-men">Mens Masters</Chip>
            </ChoiceGroup>

            <Field id="dateOfBirth" label="Date of birth" required error={errors.dateOfBirth}>
              <input id="dateOfBirth" type="date" autoComplete="bday" max={new Date().toISOString().slice(0, 10)} min="1920-01-01"
                className={`${inputClass} sm:max-w-xs`} value={form.dateOfBirth} aria-invalid={!!errors.dateOfBirth}
                onChange={(e) => set("dateOfBirth", e.target.value)} />
              {age !== null && age < minAge && (
                <p className="mt-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900" data-testid="under35-note">
                  {t.under35_note}
                </p>
              )}
            </Field>

            <SectionTitle>Your hockey</SectionTitle>
            <ChoiceGroup id="positions" label="Position(s)" required error={errors.positions}>
              {options.positions.map((p) => (
                <Chip key={p} checked={form.positions.includes(p)} onChange={() => toggle("positions", p)}>{p}</Chip>
              ))}
            </ChoiceGroup>

            <Field id="clubId" label="Current club in Hong Kong" required error={errors.clubId}>
              <select id="clubId" className={`${inputClass} sm:max-w-md`} value={form.club} aria-invalid={!!errors.clubId}
                onChange={(e) => set("club", e.target.value)}>
                <option value="">Choose your club</option>
                {options.clubs.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                <option value={OTHER_CLUB}>Other / no club</option>
              </select>
              {form.club === OTHER_CLUB && (
                <input aria-label="Club name" placeholder="Type your club, or 'None'" className={`${inputClass} mt-2 sm:max-w-md`}
                  value={form.clubOtherName} onChange={(e) => set("clubOtherName", e.target.value)} />
              )}
            </Field>

            <ChoiceGroup id="currentDivisions" label="Current division(s)" required error={errors.currentDivisions}>
              {options.divisions.map((d) => (
                <Chip key={d} checked={form.currentDivisions.includes(d)} onChange={() => toggle("currentDivisions", d, NOT_PLAYING)}>{d}</Chip>
              ))}
            </ChoiceGroup>

            <ChoiceGroup id="wantsLeagueTeam" label={t.league_question} hint={t.league_help} required error={errors.wantsLeagueTeam}>
              <Chip type="radio" name="league" checked={form.wantsLeagueTeam === true} onChange={() => set("wantsLeagueTeam", true)} testId="league-yes">Yes</Chip>
              <Chip type="radio" name="league" checked={form.wantsLeagueTeam === false} onChange={() => set("wantsLeagueTeam", false)} testId="league-no">No</Chip>
            </ChoiceGroup>

            <fieldset data-field="feeCategoryKey">
              <legend className="block text-sm font-semibold text-gray-700 mb-1.5">
                {t.fee_heading} <span className="text-red-500">*</span>
              </legend>
              <p className="-mt-1 mb-3 text-xs text-gray-500">{t.fee_help}</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {options.feeTiers.map((tier) => {
                  const checked = form.feeCategoryKey === tier.key;
                  return (
                    <label key={tier.key} className={`cursor-pointer rounded-xl border-2 p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#1E3A6E]/40 ${checked ? "border-[#1E3A6E] bg-[#EEF4FB]" : "border-gray-300 bg-white hover:border-gray-400"}`}>
                      <input type="radio" name="fee" className="sr-only" checked={checked} onChange={() => set("feeCategoryKey", tier.key)} data-testid={`fee-${tier.key}`} />
                      <span className="block text-2xl font-extrabold text-[#DE2910]">{formatHkd(tier.fee)}</span>
                      <span className="block font-semibold text-[#1E3A6E]">{tier.name}</span>
                    </label>
                  );
                })}
              </div>
              {errors.feeCategoryKey && <p role="alert" className="mt-1.5 text-sm text-red-600">{errors.feeCategoryKey}</p>}
            </fieldset>

            <SectionTitle>A bit more (optional)</SectionTitle>
            <ChoiceGroup id="interests" label="What are you interested in?">
              {options.interests.map((i) => (
                <Chip key={i} checked={form.interests.includes(i)} onChange={() => toggle("interests", i)}>{i}</Chip>
              ))}
            </ChoiceGroup>
            <ChoiceGroup id="availability" label="When are you usually available?">
              {options.availability.map((a) => (
                <Chip key={a} checked={form.availability.includes(a)} onChange={() => toggle("availability", a)}>{a}</Chip>
              ))}
            </ChoiceGroup>
            <Field id="playingExperience" label="Playing experience">
              <textarea id="playingExperience" rows={3} className={`${inputClass} resize-y`} value={form.playingExperience}
                placeholder="Where and how long have you played?" onChange={(e) => set("playingExperience", e.target.value)} />
            </Field>
            <Field id="heardAboutUs" label="How did you hear about us?">
              <input id="heardAboutUs" className={inputClass} value={form.heardAboutUs} onChange={(e) => set("heardAboutUs", e.target.value)} />
            </Field>
            <Field id="applicantNotes" label="Anything else we should know?">
              <textarea id="applicantNotes" rows={3} className={`${inputClass} resize-y`} value={form.applicantNotes}
                onChange={(e) => set("applicantNotes", e.target.value)} />
            </Field>

            {/* Spam trap: hidden from people, bots tend to fill it in. */}
            <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
              <label htmlFor="website">Website</label>
              <input id="website" name="website" tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set("website", e.target.value)} />
            </div>

            <div className="rounded-xl border border-gray-200 bg-gray-50 p-5 space-y-4">
              <h2 className="font-bold text-[#1E3A6E]">{t.notice_heading}</h2>
              <RichText content={t.notice_text} className="text-sm text-gray-600 leading-relaxed" />
              <div data-field="consent">
                <label className="flex items-start gap-3 text-sm text-gray-800 cursor-pointer">
                  <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#1E3A6E]" checked={form.consent}
                    aria-invalid={!!errors.consent} onChange={(e) => set("consent", e.target.checked)} data-testid="consent" />
                  <span>{t.consent_label} <span className="text-red-500">*</span></span>
                </label>
                {errors.consent && <p role="alert" className="mt-1.5 text-sm text-red-600">{errors.consent}</p>}
              </div>
              <label className="flex items-start gap-3 text-sm text-gray-800 cursor-pointer">
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[#1E3A6E]" checked={form.marketingOptIn}
                  onChange={(e) => set("marketingOptIn", e.target.checked)} data-testid="marketing" />
                <span>{t.marketing_label} <span className="text-gray-400">(optional)</span></span>
              </label>
            </div>

            <button type="submit" disabled={sending} data-testid="register-submit"
              className="btn-shimmer w-full bg-[#1E3A6E] text-white font-semibold py-3.5 rounded-xl hover:bg-[#16305D] transition-colors duration-150 disabled:opacity-60 disabled:cursor-not-allowed">
              {sending ? "Sending…" : t.submit_label}
            </button>
            {formError && (
              <p role="alert" className="text-sm text-red-600 text-center" data-testid="register-error">
                {formError} If it keeps going wrong, email us at{" "}
                <a href={`mailto:${contact.email}`} className="underline">{contact.email}</a>.
              </p>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
