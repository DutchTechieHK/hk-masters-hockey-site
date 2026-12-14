// Pure helpers for the public registration form (/register).
// The API checks everything again; these only give quick, friendly feedback.

export const NOT_PLAYING = "Not currently playing";
export const OTHER_CLUB = "other";

export function emptyRegistration() {
  return {
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    membershipSection: "",
    dateOfBirth: "",
    positions: [],
    club: "",
    clubOtherName: "",
    currentDivisions: [],
    wantsLeagueTeam: null,
    feeCategoryKey: "",
    interests: [],
    availability: [],
    playingExperience: "",
    heardAboutUs: "",
    applicantNotes: "",
    consent: false,
    marketingOptIn: false,
    website: "", // spam trap, stays empty for people
  };
}

/** Age in whole years on a given day (default today), or null for an invalid date. */
export function ageOn(dateOfBirth, today = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth || "")) return null;
  const [y, m, d] = dateOfBirth.split("-").map(Number);
  const born = new Date(Date.UTC(y, m - 1, d));
  if (born.getUTCFullYear() !== y || born.getUTCMonth() !== m - 1 || born.getUTCDate() !== d) return null;
  let age = today.getFullYear() - y;
  const beforeBirthday = today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d);
  if (beforeBirthday) age -= 1;
  return age >= 0 && age < 120 ? age : null;
}

/** Ticks or unticks one option. "Not currently playing" can't be combined with a division. */
export function toggleOption(list, value, exclusive = null) {
  if (list.includes(value)) return list.filter((v) => v !== value);
  if (exclusive && value === exclusive) return [value];
  return [...list.filter((v) => v !== exclusive), value];
}

/** Field errors keyed by field name. Empty object means the form can be sent. */
export function validateRegistration(form) {
  const errors = {};
  if (!form.firstName.trim()) errors.firstName = "Please enter your first name.";
  if (!form.lastName.trim()) errors.lastName = "Please enter your last name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) errors.email = "Please enter a valid email address.";
  if (form.phone.replace(/[^\d]/g, "").length < 5) errors.phone = "Please enter your WhatsApp or phone number.";
  if (!form.membershipSection) errors.membershipSection = "Please choose Ladies or Mens.";
  if (ageOn(form.dateOfBirth) === null) errors.dateOfBirth = "Please enter your date of birth.";
  if (form.positions.length === 0) errors.positions = "Please choose at least one position.";
  if (!form.club) errors.clubId = "Please choose your club.";
  else if (form.club === OTHER_CLUB && !form.clubOtherName.trim()) errors.clubId = "Please type the name of your club.";
  if (form.currentDivisions.length === 0) errors.currentDivisions = "Please choose your current division.";
  if (form.wantsLeagueTeam === null) errors.wantsLeagueTeam = "Please answer Yes or No.";
  if (!form.feeCategoryKey) errors.feeCategoryKey = "Please choose a membership fee.";
  if (!form.consent) errors.consent = "Please tick the box to agree, so we can process your registration.";
  return errors;
}

/** The body the API expects. */
export function registrationPayload(form) {
  const text = (value) => (value.trim() ? value.trim() : null);
  return {
    answers: {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      membershipSection: form.membershipSection,
      dateOfBirth: form.dateOfBirth,
      positions: form.positions,
      clubId: form.club && form.club !== OTHER_CLUB ? Number(form.club) : null,
      clubOtherName: form.club === OTHER_CLUB ? text(form.clubOtherName) : null,
      currentDivisions: form.currentDivisions,
      wantsLeagueTeam: form.wantsLeagueTeam === true,
      feeCategoryKey: form.feeCategoryKey,
      interests: form.interests,
      availability: form.availability,
      playingExperience: text(form.playingExperience),
      heardAboutUs: text(form.heardAboutUs),
      applicantNotes: text(form.applicantNotes),
    },
    consent: form.consent === true,
    marketingOptIn: form.marketingOptIn === true,
    website: form.website,
  };
}

/** Maps the API's field names ("answers.clubId") to the form's. */
export function fieldErrorsFromApi(data) {
  const out = {};
  for (const [key, message] of Object.entries(data?.fieldErrors ?? {})) {
    out[key.replace(/^answers\./, "")] = message;
  }
  if (data?.field && data?.error) out[data.field] = data.error;
  return out;
}

export function formatHkd(amount) {
  return `HK$${Number(amount).toLocaleString("en-HK", { maximumFractionDigits: 0 })}`;
}
