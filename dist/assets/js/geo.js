(function () {
  const cfg = RF.config || {};
  const NOMINATIM_URL = cfg.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
  const VIACEP_URL = cfg.VIACEP_URL || 'https://viacep.com.br/ws';
  const OSM_TILE_URL = cfg.OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const OSRM_URL = cfg.OSRM_URL || 'https://router.project-osrm.org/route/v1/driving';
  let lastNominatimRequest = 0;
  let lastCepLookup = '';

  function formatCepAddress(data) {
    const city = [data.localidade, data.uf].filter(Boolean).join(' - ');
    return [data.logradouro, data.bairro, city].filter(Boolean).join(', ').toUpperCase();
  }

  function formatGeocodeAddress(result, fallback) {
    if (!result) return fallback || '';
    if (result.display_name) return String(result.display_name).toUpperCase();
    const a = result.address || {};
    const street = [a.road || a.pedestrian || a.footway, a.house_number].filter(Boolean).join(', ');
    const city = [a.city || a.town || a.village || a.municipality, a.state].filter(Boolean).join(' - ');
    return [street, a.neighbourhood || a.suburb, city, a.postcode].filter(Boolean).join(', ').toUpperCase() || fallback || '';
  }

  function formatCoords(lat, lng) {
    return Number(lat).toFixed(6) + ', ' + Number(lng).toFixed(6);
  }

  function resetCepLookup() {
    lastCepLookup = '';
  }

  async function requestNominatim(path) {
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimRequest));
    lastNominatimRequest = Date.now() + wait;
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const response = await fetch(NOMINATIM_URL + path, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Serviço de geocodificação indisponível.');
    return response.json();
  }

  async function lookupCep(cepInput, addressInput) {
    const digits = cepInput.value.replace(/\D/g, '');
    if (digits.length !== 8 || digits === lastCepLookup) return;
    lastCepLookup = digits;
    try {
      const response = await fetch(VIACEP_URL + '/' + digits + '/json/');
      if (!response.ok) throw new Error('ViaCEP indisponível.');
      const data = await response.json();
      if (data && data.erro) {
        RF.ui.toast('CEP não encontrado.', 'warning');
        return;
      }
      const formatted = data ? formatCepAddress(data) : '';
      if (!formatted) {
        RF.ui.toast('Endereço não retornado para este CEP.', 'warning');
        return;
      }
      addressInput.value = formatted;
      RF.ui.toast('Endereço preenchido pelo CEP.');
    } catch (err) {
      RF.ui.toast('Não foi possível consultar o CEP. Digite o endereço manualmente.', 'warning');
    }
  }

  function extractCep(text) {
    const match = String(text || '').match(/\b\d{5}-?\d{3}\b/);
    return match ? match[0].replace(/\D/g, '') : '';
  }

  function normalizeGeoText(text) {
    return String(text || '')
      .replace(/\s*\([^)]*\)/g, ' ')
      .replace(/\bCEP\s*:?\s*/gi, ' ')
      .replace(/\b(REGIÃO SUDESTE|BRASIL)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\s*,\s*/g, ', ')
      .replace(/,\s*,/g, ',')
      .replace(/^,\s*|\s*,$/g, '')
      .trim();
  }

  function geocodeCandidates(text) {
    const original = String(text || '').trim();
    const cep = extractCep(original);
    const clean = normalizeGeoText(original);
    const segments = clean.split(',').map((part) => part.trim()).filter(Boolean);
    const cityState = segments.find((part) => /\s-\s[A-Z]{2}$/i.test(part)) || '';
    const cityStateMatch = cityState.match(/^(.*?)\s*-\s*([A-Z]{2})$/i);
    const street = segments[0] || '';
    const city = cityStateMatch ? cityStateMatch[1].trim() : '';
    const state = cityStateMatch ? cityStateMatch[2].trim() : '';
    const withoutCep = clean
      .replace(/\b\d{5}-?\d{3}\b/g, '')
      .replace(/,\s*,/g, ',')
      .replace(/^,\s*|\s*,$/g, '')
      .trim();
    const candidates = [];
    const add = (query, params) => {
      const key = (query || '') + '|' + JSON.stringify(params || {});
      if (!candidates.some((c) => c.key === key)) candidates.push({ key, query, params });
    };
    if (clean) add(clean, null);
    if (street && city && state) add('', { street, city, state, country: 'Brasil' });
    if (cep) add('', { postalcode: cep });
    if (withoutCep && withoutCep !== clean) add(withoutCep, null);
    if (original && original !== clean) add(original, null);
    return candidates.map((c) => ({ query: c.query, params: c.params }));
  }

  function searchPath(query, params) {
    const parts = ['format=jsonv2', 'countrycodes=br', 'limit=1', 'addressdetails=1', 'accept-language=pt-BR'];
    if (query) parts.push('q=' + encodeURIComponent(query));
    Object.keys(params || {}).forEach((key) => parts.push(key + '=' + encodeURIComponent(params[key])));
    return '/search?' + parts.join('&');
  }

  function reversePath(lat, lng) {
    return '/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=pt-BR&lat=' +
      encodeURIComponent(lat) + '&lon=' + encodeURIComponent(lng);
  }

  function normalizePoint(point) {
    if (Array.isArray(point)) {
      const lat = Number(point[0]);
      const lng = Number(point[1]);
      return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
    }
    if (!point) return null;
    const lat = Number(point.latitude !== undefined ? point.latitude : point.lat);
    const lng = Number(point.longitude !== undefined ? point.longitude : point.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  }

  async function geocode(query) {
    const text = String(query || '').trim();
    if (!text) return null;
    let lastError = null;
    for (const candidate of geocodeCandidates(text)) {
      try {
        const data = await requestNominatim(searchPath(candidate.query, candidate.params));
        if (!Array.isArray(data) || !data.length) continue;
        for (const item of data) {
          const point = normalizePoint({ lat: item.lat, lng: item.lon });
          if (!point) continue;
          return {
            lat: point.lat,
            lng: point.lng,
            label: formatGeocodeAddress(item, text)
          };
        }
      } catch (err) {
        lastError = err;
      }
    }
    if (lastError) throw lastError;
    return null;
  }

  async function routeDistanceKm(origin, destination) {
    const a = normalizePoint(origin);
    const b = normalizePoint(destination);
    if (!a || !b) throw new Error('Origem ou destino sem coordenadas válidas.');
    const url = OSRM_URL + '/' + a.lng + ',' + a.lat + ';' + b.lng + ',' + b.lat + '?overview=false&steps=false';
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Serviço de distância indisponível.');
    const data = await response.json();
    const meters = data && Array.isArray(data.routes) && data.routes.length
      ? Number(data.routes[0].distance)
      : NaN;
    if (!Number.isFinite(meters)) throw new Error('Distância não retornada.');
    return Math.round((meters / 1000) * 100) / 100;
  }

  function openMapPicker(addressInput, picked, onSaved) {
    const L = window.L;
    if (!L || !L.map) {
      RF.ui.toast('Biblioteca do mapa não carregada. Verifique a conexão.', 'warning');
      return;
    }

    const hasCoords = Number.isFinite(picked.latitude) && Number.isFinite(picked.longitude);
    const initial = hasCoords ? [picked.latitude, picked.longitude] : [-23.55052, -46.633308];

    RF.ui.openModal({
      title: 'Selecionar local no mapa',
      subtitle: 'Clique no mapa ou arraste o marcador para escolher o local.',
      size: 'max-w-4xl',
      content: `
        <div class="space-y-3">
          <div class="flex gap-2">
            <input id="rf-map-search" class="input" type="text" placeholder="Buscar endereço (opcional)" />
            <button type="button" id="rf-map-search-btn" class="btn-secondary shrink-0">Buscar</button>
          </div>
          <div id="rf-map-canvas" class="h-[360px] w-full rounded-xl border border-slate-200 bg-slate-100"></div>
          <p id="rf-map-status" class="text-xs text-slate-500">Clique no mapa para escolher o local.</p>
        </div>`,
      footer: `
        <button type="button" data-modal-close class="btn-secondary">Cancelar</button>
        <button type="button" data-map-confirm class="btn-primary">Usar este local</button>`,
      onMount(root, close) {
        const canvas = root.querySelector('#rf-map-canvas');
        const searchInput = root.querySelector('#rf-map-search');
        const searchBtn = root.querySelector('#rf-map-search-btn');
        const statusEl = root.querySelector('#rf-map-status');
        const confirmBtn = root.querySelector('[data-map-confirm]');

        const map = L.map(canvas).setView(initial, hasCoords ? 17 : 15);
        const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors | ' +
          '<a href="https://www.openstreetmap.org/fixthemap" target="_blank">Reportar problema</a>';
        L.tileLayer(OSM_TILE_URL, { maxZoom: 19, attribution: attribution }).addTo(map);
        const marker = L.marker(initial, { draggable: true }).addTo(map);
        L.control.scale({ imperial: false, metric: true }).addTo(map);

        const chosen = {
          lat: initial[0],
          lng: initial[1],
          address: addressInput.value.trim()
        };
        let changed = !hasCoords || !chosen.address;

        function setStatus(text) {
          statusEl.textContent = text;
        }

        function setBusy(busy) {
          confirmBtn.disabled = busy;
          searchBtn.disabled = busy;
        }

        function setPosition(lat, lng, address, updateChanged) {
          const position = [lat, lng];
          marker.setLatLng(position);
          map.setView(position, Math.max(map.getZoom(), 16));
          chosen.lat = lat;
          chosen.lng = lng;
          if (address) chosen.address = address;
          if (updateChanged) changed = updateChanged;
          setStatus(chosen.address ? chosen.address : formatCoords(lat, lng));
        }

        marker.on('dragend', function () {
          const position = marker.getLatLng();
          chosen.lat = position.lat;
          chosen.lng = position.lng;
          changed = true;
          setStatus(formatCoords(position.lat, position.lng));
        });

        map.on('click', function (event) {
          marker.setLatLng(event.latlng);
          chosen.lat = event.latlng.lat;
          chosen.lng = event.latlng.lng;
          changed = true;
          setStatus(formatCoords(event.latlng.lat, event.latlng.lng));
        });

        async function runSearch() {
          const query = searchInput.value.trim();
          if (!query) {
            RF.ui.toast('Digite um endereço para buscar.', 'warning');
            return;
          }
          setBusy(true);
          setStatus('Buscando endereço…');
          try {
            const data = await requestNominatim(searchPath(query));
            if (!Array.isArray(data) || !data.length) {
              setStatus('Nenhum local encontrado. Ajuste a busca ou clique no mapa.');
              RF.ui.toast('Nenhum local encontrado.', 'warning');
              return;
            }
            const lat = Number(data[0].lat);
            const lng = Number(data[0].lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error('Local inválido.');
            setPosition(lat, lng, formatGeocodeAddress(data[0], query), false);
          } catch (err) {
            setStatus('Não foi possível buscar. Tente novamente ou clique no mapa.');
            RF.ui.toast('Não foi possível buscar o endereço.', 'warning');
          } finally {
            setBusy(false);
          }
        }

        searchBtn.addEventListener('click', runSearch);
        searchInput.addEventListener('keydown', function (event) {
          if (event.key === 'Enter') {
            event.preventDefault();
            runSearch();
          }
        });

        confirmBtn.addEventListener('click', async function () {
          if (confirmBtn.disabled) return;
          setBusy(true);
          try {
            if (changed) {
              const data = await requestNominatim(reversePath(chosen.lat, chosen.lng));
              if (data && (data.display_name || data.address)) {
                chosen.address = formatGeocodeAddress(data, chosen.address);
              } else {
                RF.ui.toast('Endereço não encontrado para o ponto. Ajuste manualmente.', 'warning');
              }
            }
            addressInput.value = String(chosen.address || '').toUpperCase();
            picked.latitude = chosen.lat;
            picked.longitude = chosen.lng;
            if (typeof onSaved === 'function') onSaved({ lat: chosen.lat, lng: chosen.lng, address: addressInput.value });
            RF.ui.toast('Endereço preenchido pelo mapa.');
            close();
          } catch (err) {
            addressInput.value = String(chosen.address || '').toUpperCase();
            picked.latitude = chosen.lat;
            picked.longitude = chosen.lng;
            if (typeof onSaved === 'function') onSaved({ lat: chosen.lat, lng: chosen.lng, address: addressInput.value });
            RF.ui.toast('Não foi possível buscar o endereço. Coordenadas salvas; ajuste o texto manualmente.', 'warning');
            close();
          } finally {
            setBusy(false);
          }
        });

        setTimeout(function () {
          map.invalidateSize();
        }, 50);

        if (!hasCoords && chosen.address) {
          setBusy(true);
          setStatus('Localizando o endereço informado…');
          requestNominatim(searchPath(chosen.address))
            .then(function (data) {
              if (!Array.isArray(data) || !data.length) {
                setStatus('Endereço não localizado no mapa. Clique no ponto desejado.');
                return;
              }
              const lat = Number(data[0].lat);
              const lng = Number(data[0].lon);
              if (Number.isFinite(lat) && Number.isFinite(lng)) {
                setPosition(lat, lng, formatGeocodeAddress(data[0], chosen.address), false);
              }
            })
            .catch(function () {
              setStatus('Não foi possível localizar o endereço. Clique no mapa para escolher o ponto.');
            })
            .finally(function () {
              setBusy(false);
            });
        }
      }
    });
  }

  RF.geo = {
    lookupCep: lookupCep,
    openMapPicker: openMapPicker,
    formatCoords: formatCoords,
    resetCepLookup: resetCepLookup,
    geocode: geocode,
    routeDistanceKm: routeDistanceKm
  };
})();
