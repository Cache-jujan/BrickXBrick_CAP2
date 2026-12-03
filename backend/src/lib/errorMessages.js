// errorMessages.js: the one plain sentence a person sees when something fails that they could not
// have caused (a bug, a database that is down). It says what to do next and never shows technical
// text. The real cause stays in the server log. The web and phone apps translate this exact
// sentence (shared/i18n/messages.json, key errors.server_generic).
const GENERIC_ERROR_MESSAGE =
  "Something went wrong on our side. Please try again. If it keeps happening, tell your System Administrator.";

module.exports = { GENERIC_ERROR_MESSAGE };
