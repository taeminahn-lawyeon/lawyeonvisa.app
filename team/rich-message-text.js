(() => {
  'use strict';
  // A format signature distinguishes new styled bodies from older literal text such as "<b>".
  const richPrefix='\u2063\u2062\u2063';
  function plainText(value) {
    if(typeof value!=='string' || !value.startsWith(richPrefix))return value;
    return value.slice(richPrefix.length).replace(/\\(\\|<\/?[bius]>)|<\/?[bius]>/g,(_,literal)=>literal || '');
  }
  globalThis.MessengerRichText=Object.freeze({richPrefix,plainText});
})();
