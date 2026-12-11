// roon-browse.js
'use strict';

let browse = null;
let generation = 0;


// -----------------------------------------------------------------------------
// Core attachment
// -----------------------------------------------------------------------------

function attach(core) {
  detach();

  const service = core?.services?.RoonApiBrowse;

  if (!service) {
    throw new Error('Roon Browse service is unavailable');
  }

  browse = service;

  return browse;
}

function getBrowse() {
  if (!browse) {
    throw new Error('Browse is not connected');
  }

  return browse;
}


// -----------------------------------------------------------------------------
// Browse requests
// -----------------------------------------------------------------------------

function invoke(method, options = {}) {
  const currentGeneration = generation;
  const service = getBrowse();

  return new Promise((resolve, reject) => {
    if (typeof service[method] !== 'function') {
      return reject(new Error(`Unsupported Browse method: ${method}`));
    }

    service[method](options, (error, body) => {
      // Reject callbacks belonging to a previous Core.
      if (currentGeneration !== generation) {
        return reject(
          new Error('Roon Core changed during Browse request')
        );
      }

      if (error) {
        reject(new Error(String(error)));
      } else {
        resolve(body);
      }
    });
  });
}

function browseList(options = {}) {
  return invoke('browse', options);
}

function loadList(options = {}) {
  return invoke('load', options);
}


// -----------------------------------------------------------------------------
// Cleanup
// -----------------------------------------------------------------------------

function detach() {
  // Invalidate outstanding callbacks from the previous Core.
  generation++;

  browse = null;
}


// Exports
module.exports = {
  attach,
  getBrowse,
  browseList,
  loadList,
  detach
};