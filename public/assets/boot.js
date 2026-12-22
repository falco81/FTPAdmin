// Runs before first paint so theme and language never flash.
(function () {
  var r = document.documentElement;
  try {
    if (localStorage.getItem('ftpadmin.theme') === 'light') r.dataset.theme = 'light';
    if (localStorage.getItem('ftpadmin.lang') === 'cs') r.lang = 'cs';
  } catch (e) { /* storage blocked: defaults stay */ }
})();
