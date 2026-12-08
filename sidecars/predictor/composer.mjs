export function composer(io) {
  let serial = 1, owner = io.read().owner, suggestion = '', consumed = false;
  let composing = false, ending = false, compositionEpoch = 0;
  function drop() { serial++; consumed = true; suggestion = ''; io.render('') }
  function valid(s = io.read()) {
    if (s.owner !== owner) { drop(); return false }
    if (composing || ending) { io.render(''); return false }
    if (s.draft || s.blocked) { io.render(''); return false }
    return !consumed;
  }
  function refresh() { return valid() && io.render(suggestion) === true }
  return {
    lease() { return serial }, available() { return !consumed }, hasSuggestion() { return !!suggestion }, drop, refresh,
    offer(lease,text) {
      if (lease !== serial || consumed) return false;
      suggestion = text; return refresh();
    },
    input(type) {
      if (composing || ending || type === 'insertCompositionText') { io.render(''); return }
      refresh();
    },
    start() { composing = true; ending = false; compositionEpoch++; io.render('') },
    end() {
      const epoch = ++compositionEpoch;
      composing = false; ending = true;
      io.frame(()=>{ if (epoch === compositionEpoch) { ending = false; refresh() } });
    },
    key(event) {
      if (composing || ending || event.isComposing || event.keyCode === 229) return false;
      if (event.key === 'Escape') { io.ignore?.(); drop(); return false }
      if (event.key !== 'Tab' || !event.isTrusted || event.repeat || event.ctrlKey || event.altKey ||
          event.metaKey || event.shiftKey || !suggestion) return false;
      const s = io.read();
      if (!valid(s) || !s.focused) return false;
      const inserted = io.insert(suggestion) === true;
      refresh();
      return inserted;
    }
  };
}
