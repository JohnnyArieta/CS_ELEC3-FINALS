// ============================================
// CONFIGURATION
// ============================================

const SUPABASE_URL = 'https://mhhlnknzmpcqflhgbsca.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_XNbfsUbhPDcVK5G1_SOIAw_hlNClB7K';

const supabaseclient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const STORAGE_BUCKET = 'travel-photos';

// ============================================
// MAP INITIALIZATION
// ============================================

const map = L.map('map').setView([14.5995, 120.9842], 6);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© OpenStreetMap contributors'
}).addTo(map);

// ============================================
// LEAFLET.DRAW SETUP
// ============================================

const drawControl = new L.Control.Draw({
  draw: {
    marker: true,
    polygon: { allowIntersection: false, showArea: false },
    circle: false,
    polyline: false,
    rectangle: false
  },
  edit: false
});
map.addControl(drawControl);

// ============================================
// STATE MANAGEMENT
// ============================================

let markers = {};
let tempMarker = null;
let drawnPolygon = null;
let bufferLayer = null;
let proximityCircle = null;
let currentEntryId = null;
let fullEntries = [];
let allEntries = [];
let activeSpatialMode = null;
let proximityQueryTimer = null;
let currentPhotoFile = null;

// ============================================
// READ: Load Entries from Database
// ============================================

async function loadEntries() {
  const { data, error } = await supabaseclient
    .from('locations')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error loading entries:', error);
    alert('Failed to load entries. Please check your Supabase connection.');
    return;
  }

  fullEntries = data || [];
  allEntries = fullEntries.slice();
  populateBufferEntrySelect();
  renderMarkers();
  renderEntryList();
  updateCount();
  console.log(`Loaded ${allEntries.length} entries`);
}

function populateBufferEntrySelect() {
  const select = document.getElementById('bufferEntrySelect');
  select.innerHTML = '';
  if (fullEntries.length === 0) {
    select.innerHTML = '<option value="">No entries yet</option>';
    return;
  }
  fullEntries.forEach(entry => {
    const opt = document.createElement('option');
    opt.value = entry.id;
    opt.textContent = entry.title + (entry.location ? ` — ${entry.location}` : '');
    select.appendChild(opt);
  });
}

// ============================================
// RENDER: Display Markers on Map
// ============================================

function renderMarkers() {
  Object.values(markers).forEach(marker => map.removeLayer(marker));
  markers = {};

  allEntries.forEach(entry => {
    const marker = L.marker([entry.lat, entry.lng]).addTo(map);

    const stars = getStars(entry.rating || 3);
    let imageHtml = '';
    const photoUrl = getPhotoUrl(entry);
    if (photoUrl) {
      imageHtml = `<img src="${photoUrl}" class="popup-image" onclick="openLightbox('${photoUrl}')" style="cursor:pointer" onerror="this.style.display='none'">`;
    }

    const popupContent = `
      ${imageHtml}
      <div class="popup-title">${entry.title}</div>
      ${entry.location ? `<div class="popup-location">📍 ${entry.location}</div>` : ''}
      <div class="popup-rating">${stars}</div>
      ${entry.visit_date ? `<div class="popup-date">📅 ${entry.visit_date}</div>` : ''}
      <div style="margin-top: 10px; text-align: center;">
        <small><a href="#" onclick="openViewModal(${entry.id}); return false;">View Details</a></small>
      </div>
    `;

    marker.bindPopup(popupContent);
    markers[entry.id] = marker;
  });
}

// ============================================
// RENDER: Entry List in Sidebar
// ============================================

function renderEntryList(filter = '') {
  const list = document.getElementById('entryList');
  list.innerHTML = '';

  const filteredEntries = allEntries.filter(entry => {
    const s = filter.toLowerCase();
    return entry.title.toLowerCase().includes(s) ||
           (entry.location && entry.location.toLowerCase().includes(s)) ||
           (entry.notes && entry.notes.toLowerCase().includes(s));
  });

  if (filteredEntries.length === 0) {
    list.innerHTML = '<li class="entry-list-empty">No entries found</li>';
    return;
  }

  filteredEntries.forEach(entry => {
    const stars = getStars(entry.rating || 3);
    const badge = entry.is_public !== false ? '' : '<span class="badge private" style="margin-left:6px;font-size:10px">Private</span>';
    const li = document.createElement('li');
    li.innerHTML = `
      <h4>${entry.title} ${badge}</h4>
      ${entry.location ? `<p>📍 ${entry.location}</p>` : ''}
      <p class="entry-rating">${stars}</p>
      ${entry.visit_date ? `<p class="entry-date">📅 ${entry.visit_date}</p>` : ''}
      ${entry._distance_m != null ? `<p class="entry-distance">↔ ${formatDistance(entry._distance_m)}</p>` : ''}
    `;
    li.onclick = () => openViewModal(entry.id);
    list.appendChild(li);
  });
}

// ============================================
// HELPERS
// ============================================

function getStars(rating) {
  const full = '★'.repeat(rating);
  const empty = '☆'.repeat(5 - rating);
  return full + empty;
}

function getPhotoUrl(entry) {
  if (entry.photo_path) {
    const { data } = supabaseclient.storage.from(STORAGE_BUCKET).getPublicUrl(entry.photo_path);
    return data.publicUrl;
  }
  if (entry.imageurl) return entry.imageurl;
  return null;
}

function updateCount() {
  document.getElementById('locationCount').textContent = `${allEntries.length} entries`;
}

function formatDistance(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatArea(sqMeters) {
  if (sqMeters < 1e6) return `${Math.round(sqMeters).toLocaleString()} m²`;
  return `${(sqMeters / 1e6).toFixed(2)} km²`;
}

// ============================================
// CREATE: Handle Drawing New Marker
// ============================================

map.on('draw:created', (e) => {
  if (e.layerType === 'marker') {
    if (tempMarker) map.removeLayer(tempMarker);
    tempMarker = e.layer.addTo(map);
    const { lat, lng } = tempMarker.getLatLng();
    document.getElementById('lat').value = lat;
    document.getElementById('lng').value = lng;
    document.getElementById('entryId').value = '';
    document.getElementById('formTitle').textContent = 'New Travel Entry';
    resetForm();
    openModal('formModal');
  } else if (e.layerType === 'polygon') {
    setActiveSpatialMode('geofence');
    clearSpatialOverlays('geofence');
    drawnPolygon = e.layer.addTo(map);
    drawnPolygon.setStyle({ className: 'geofence-polygon' });
    performGeofenceQuery(drawnPolygon.getLatLngs());
  }
});

// ============================================
// PHOTO UPLOAD
// ============================================

document.getElementById('photoUpload').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  currentPhotoFile = file;
  const reader = new FileReader();
  reader.onload = (ev) => {
    document.getElementById('previewImg').src = ev.target.result;
    document.getElementById('photoPreview').classList.remove('hidden');
  };
  reader.readAsDataURL(file);
});

document.getElementById('removePhotoBtn').addEventListener('click', () => {
  currentPhotoFile = null;
  document.getElementById('photoUpload').value = '';
  document.getElementById('photoPreview').classList.add('hidden');
  document.getElementById('previewImg').src = '';
});

async function uploadPhoto(file) {
  if (!file) return null;
  const ext = file.name.split('.').pop();
  const fileName = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${ext}`;
  const { error } = await supabaseclient.storage.from(STORAGE_BUCKET).upload(fileName, file);
  if (error) {
    console.error('Upload error:', error);
    return null;
  }
  return fileName;
}

// ============================================
// CREATE/UPDATE: Form Submission
// ============================================

document.getElementById('journalForm').addEventListener('submit', async (e) => {
  e.preventDefault();

  const id = document.getElementById('entryId').value;
  const title = document.getElementById('title').value.trim();
  const location = document.getElementById('location').value.trim();
  const notes = document.getElementById('notes').value.trim();
  const visit_date = document.getElementById('visit_date').value;
  const rating = parseInt(document.getElementById('rating').value);
  const is_public = document.getElementById('is_public').checked;
  const imageurl = document.getElementById('imageUrl').value.trim();
  const lat = parseFloat(document.getElementById('lat').value);
  const lng = parseFloat(document.getElementById('lng').value);

  if (!title || !lat || !lng) {
    alert('Please fill in all required fields.');
    return;
  }

  let photo_path = null;

  if (currentPhotoFile) {
    photo_path = await uploadPhoto(currentPhotoFile);
    if (!photo_path) {
      alert('Failed to upload photo. Please try again.');
      return;
    }
  }

  const entryData = { title, location, notes, visit_date, rating, is_public, lat, lng };

  if (imageurl) entryData.imageurl = imageurl;
  if (photo_path) entryData.photo_path = photo_path;

  let result;
  if (id) {
    const oldEntry = allEntries.find(e => e.id === parseInt(id));
    if (oldEntry && oldEntry.photo_path && !photo_path) {
      entryData.photo_path = oldEntry.photo_path;
    }
    result = await supabaseclient.from('locations').update(entryData).eq('id', id);
  } else {
    result = await supabaseclient.from('locations').insert([entryData]);
  }

  const { error } = result;

  if (error) {
    alert('Error: ' + error.message);
    if (!id && tempMarker) {
      map.removeLayer(tempMarker);
      tempMarker = null;
    }
  } else {
    alert(id ? 'Entry updated successfully!' : 'Entry saved successfully!');
    closeModal('formModal');
    if (!id && tempMarker) {
      map.removeLayer(tempMarker);
      tempMarker = null;
    }
    loadEntries();
  }
});

// ============================================
// READ: Open View Modal
// ============================================

function openViewModal(id) {
  const entry = allEntries.find(e => e.id === id);
  if (!entry) return;

  currentEntryId = id;
  const photoUrl = getPhotoUrl(entry);

  const imageContainer = document.getElementById('viewImageContainer');
  if (photoUrl) {
    imageContainer.innerHTML = `<img src="${photoUrl}" alt="Travel Image" onclick="openLightbox('${photoUrl}')">`;
    imageContainer.style.display = 'block';
  } else {
    imageContainer.innerHTML = '';
    imageContainer.style.display = 'none';
  }

  document.getElementById('viewRating').textContent = getStars(entry.rating || 3);
  const badge = document.getElementById('viewPublicBadge');
  if (entry.is_public !== false) {
    badge.textContent = 'Public';
    badge.className = 'badge public';
  } else {
    badge.textContent = 'Private';
    badge.className = 'badge private';
  }
  document.getElementById('viewTitle').textContent = entry.title;
  document.getElementById('viewLocation').innerHTML = entry.location ? `<strong>📍</strong> ${entry.location}` : '';
  document.getElementById('viewVisitDate').innerHTML = entry.visit_date ? `<strong>📅</strong> ${entry.visit_date}` : '';
  document.getElementById('viewNotes').textContent = entry.notes || 'No notes added yet.';

  openModal('viewModal');

  if (markers[id]) {
    map.setView([entry.lat, entry.lng], 14);
    markers[id].openPopup();
  }
}

// ============================================
// UPDATE: Open Edit Modal
// ============================================

document.getElementById('bufferFromViewBtn').addEventListener('click', () => {
  if (!currentEntryId) return;
  closeModal('viewModal');
  document.getElementById('bufferEntrySelect').value = String(currentEntryId);
  clearSpatialOverlays('buffer');
  setActiveSpatialMode('buffer');
  const bufferKm = parseInt(document.getElementById('bufferRadiusSlider').value, 10);
  performBufferFromEntry(currentEntryId, bufferKm * 1000);
});

document.getElementById('editBtn').addEventListener('click', () => {
  const entry = allEntries.find(e => e.id === currentEntryId);
  if (!entry) return;

  closeModal('viewModal');

  document.getElementById('entryId').value = entry.id;
  document.getElementById('lat').value = entry.lat;
  document.getElementById('lng').value = entry.lng;
  document.getElementById('title').value = entry.title;
  document.getElementById('location').value = entry.location || '';
  document.getElementById('visit_date').value = entry.visit_date || '';
  document.getElementById('rating').value = entry.rating || 3;
  document.getElementById('is_public').checked = entry.is_public !== false;
  document.getElementById('notes').value = entry.notes || '';
  document.getElementById('imageUrl').value = entry.imageurl || '';
  document.getElementById('formTitle').textContent = 'Edit Travel Entry';

  const photoUrl = getPhotoUrl(entry);
  if (photoUrl) {
    document.getElementById('previewImg').src = photoUrl;
    document.getElementById('photoPreview').classList.remove('hidden');
  }

  openModal('formModal');
});

// ============================================
// DELETE
// ============================================

document.getElementById('deleteBtn').addEventListener('click', () => openModal('deleteModal'));

document.getElementById('confirmDeleteBtn').addEventListener('click', async () => {
  if (!currentEntryId) return;

  const entry = allEntries.find(e => e.id === currentEntryId);

  const { error } = await supabaseclient
    .from('locations')
    .delete()
    .eq('id', currentEntryId);

  if (error) {
    alert('Error deleting entry: ' + error.message);
  } else {
    if (entry && entry.photo_path) {
      supabaseclient.storage.from(STORAGE_BUCKET).remove([entry.photo_path]);
    }
    alert('Entry deleted successfully!');
    closeModal('deleteModal');
    closeModal('viewModal');
    loadEntries();
  }
});

// ============================================
// CANCEL
// ============================================

document.getElementById('cancelBtn').addEventListener('click', () => {
  if (tempMarker) { map.removeLayer(tempMarker); tempMarker = null; }
  closeModal('formModal');
});

document.getElementById('cancelDeleteBtn').addEventListener('click', () => closeModal('deleteModal'));

document.getElementById('closeViewBtn').addEventListener('click', () => closeModal('viewModal'));

// ============================================
// SEARCH
// ============================================

document.getElementById('searchInput').addEventListener('input', (e) => renderEntryList(e.target.value));

// ============================================
// MODAL HELPERS
// ============================================

function openModal(modalId) {
  document.getElementById(modalId).classList.remove('hidden');
}

function closeModal(modalId) {
  document.getElementById(modalId).classList.add('hidden');
}

function resetForm() {
  document.getElementById('journalForm').reset();
  document.getElementById('photoPreview').classList.add('hidden');
  document.getElementById('previewImg').src = '';
  currentPhotoFile = null;
  document.getElementById('rating').value = '3';
  document.getElementById('is_public').checked = true;
}

// ============================================
// LIGHTBOX
// ============================================

function openLightbox(imageUrl) {
  document.getElementById('lightboxImage').src = imageUrl;
  document.getElementById('lightboxModal').classList.remove('hidden');
}

function closeLightbox() {
  document.getElementById('lightboxModal').classList.add('hidden');
}

document.getElementById('closeLightbox').addEventListener('click', closeLightbox);

document.getElementById('lightboxModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('lightboxModal')) closeLightbox();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeLightbox();
});

// ============================================
// POSTGIS SPATIAL QUERIES (no client-side fallback)
// ============================================

function latLngsToPolygonWkt(latlngs) {
  const ring = latlngs[0].map(ll => `${ll.lng} ${ll.lat}`);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first !== last) ring.push(first);
  return `POLYGON((${ring.join(', ')}))`;
}

function showPostGisError(feature, error) {
  console.error(`${feature} PostGIS error:`, error);
  alert(
    `${feature} failed.\n\n` +
    (error.message || error) +
    '\n\nRun setup.sql in Supabase SQL Editor (PostGIS functions + geom column).'
  );
}

function setActiveSpatialMode(mode) {
  activeSpatialMode = mode;
  document.querySelectorAll('.spatial-btn').forEach(btn => btn.classList.remove('active'));
  document.getElementById('proximityControl').classList.add('hidden');
  document.getElementById('bufferControl').classList.add('hidden');

  if (mode === 'proximity') {
    document.getElementById('proximityBtn').classList.add('active');
    document.getElementById('proximityControl').classList.remove('hidden');
  } else if (mode === 'buffer') {
    document.getElementById('bufferBtn').classList.add('active');
    document.getElementById('bufferControl').classList.remove('hidden');
  } else if (mode === 'geofence') {
    document.getElementById('geofenceBtn').classList.add('active');
  }
}

function showSpatialResult(mode, text) {
  const bar = document.getElementById('spatialResult');
  const badge = document.getElementById('spatialResultBadge');
  badge.className = 'spatial-badge ' + mode;
  badge.textContent = mode === 'proximity' ? 'Proximity' : mode === 'geofence' ? 'Geofence' : 'Buffer';
  document.getElementById('spatialResultText').textContent = text;
  bar.classList.remove('hidden');
}

function applySpatialResults(entries, mode, message) {
  allEntries = entries || [];
  renderMarkers();
  renderEntryList();
  updateCount();
  showSpatialResult(mode, message);
}

function removeAllProximityCircles() {
  map.eachLayer(layer => {
    if (layer instanceof L.Circle && layer.options.className === 'proximity-zone') {
      map.removeLayer(layer);
    }
  });
  proximityCircle = null;
}

function removeAllGeofenceLayers() {
  map.eachLayer(layer => {
    if (layer instanceof L.Polygon && layer.options.className === 'geofence-polygon') {
      map.removeLayer(layer);
    }
  });
  drawnPolygon = null;
}

function removeAllBufferLayers() {
  map.eachLayer(layer => {
    if (layer instanceof L.Polygon && layer.options.className === 'buffer-zone') {
      map.removeLayer(layer);
    }
  });
  bufferLayer = null;
}

function clearSpatialOverlays(keep) {
  if (keep !== 'proximity') removeAllProximityCircles();
  if (keep !== 'geofence') removeAllGeofenceLayers();
  if (keep !== 'buffer') removeAllBufferLayers();
}

/** Clears Near Here, geofence polygon, buffer zone, filters, and map overlays. */
function clearSpatialFilters() {
  clearSpatialOverlays();

  activeSpatialMode = null;
  clearTimeout(proximityQueryTimer);

  document.querySelectorAll('.spatial-btn').forEach(btn => btn.classList.remove('active'));
  document.getElementById('proximityControl').classList.add('hidden');
  document.getElementById('bufferControl').classList.add('hidden');
  document.getElementById('spatialResult').classList.add('hidden');

  allEntries = fullEntries.map(entry => {
    const clean = { ...entry };
    delete clean._distance_m;
    delete clean.distance_meters;
    return clean;
  });

  renderMarkers();
  renderEntryList();
  updateCount();
}

function wktPolygonToLatLngs(wkt) {
  const match = wkt && wkt.match(/\(\(([^)]+)\)\)/);
  if (!match) return null;
  return match[1].split(',').map(pair => {
    const [lng, lat] = pair.trim().split(/\s+/).map(Number);
    return [lat, lng];
  });
}

function getProximityRadiusMeters() {
  return parseInt(document.getElementById('proximityRadiusSlider').value, 10) * 1000;
}

/** One circle only — moves with the map instead of stacking new layers. */
function updateProximityCircle(lat, lng, radiusMeters) {
  if (proximityCircle) {
    proximityCircle.setLatLng([lat, lng]);
    proximityCircle.setRadius(radiusMeters);
    return;
  }
  proximityCircle = L.circle([lat, lng], {
    radius: radiusMeters,
    className: 'proximity-zone',
    interactive: false
  }).addTo(map);
}

function syncProximityCircleToMapCenter() {
  const center = map.getCenter();
  updateProximityCircle(center.lat, center.lng, getProximityRadiusMeters());
}

// 1) PROXIMITY — map center + ST_DWithin (exact distance returned)
async function runProximityQuery() {
  const center = map.getCenter();
  const radiusMeters = getProximityRadiusMeters();

  const { data, error } = await supabaseclient.rpc('find_nearby_entries', {
    ref_lat: center.lat,
    ref_lng: center.lng,
    radius_meters: radiusMeters
  });

  if (error) {
    showPostGisError('Proximity search', error);
    return;
  }

  const entries = (data || []).map(row => ({
    ...row,
    _distance_m: row.distance_meters
  }));

  applySpatialResults(
    entries,
    'proximity',
    `${entries.length} entries within ${formatDistance(radiusMeters)} of map center`
  );
}

function scheduleProximityQuery(delayMs = 350) {
  clearTimeout(proximityQueryTimer);
  proximityQueryTimer = setTimeout(runProximityQuery, delayMs);
}

// 2) GEOFENCING — custom polygon + ST_Covers
async function performGeofenceQuery(latlngs) {
  const polygonWkt = latLngsToPolygonWkt(latlngs);

  const [entriesRes, areaRes] = await Promise.all([
    supabaseclient.rpc('find_entries_in_polygon', { polygon_wkt: polygonWkt }),
    supabaseclient.rpc('get_polygon_area_sq_m', { polygon_wkt: polygonWkt })
  ]);

  if (entriesRes.error) {
    showPostGisError('Geofencing', entriesRes.error);
    return;
  }

  const entries = entriesRes.data || [];
  const areaText = areaRes.data != null ? formatArea(areaRes.data) : '';

  clearSpatialOverlays('geofence');
  applySpatialResults(
    entries,
    'geofence',
    `${entries.length} entries inside polygon${areaText ? ` (${areaText})` : ''}`
  );
}

// 3) BUFFER ZONE — ST_Buffer around a chosen journal entry
async function performBufferFromEntry(entryId, bufferMeters) {
  const source = fullEntries.find(e => e.id === entryId || e.id === parseInt(entryId, 10));
  if (!source) {
    alert('Select a journal entry to buffer around.');
    return;
  }

  const [entriesRes, wktRes] = await Promise.all([
    supabaseclient.rpc('find_entries_in_buffer_from_entry', {
      source_entry_id: source.id,
      buffer_meters: bufferMeters
    }),
    supabaseclient.rpc('get_entry_buffer_wkt', {
      source_entry_id: source.id,
      buffer_meters: bufferMeters
    })
  ]);

  if (entriesRes.error) {
    showPostGisError('Buffer zone', entriesRes.error);
    return;
  }

  const entries = entriesRes.data || [];

  if (wktRes.data) {
    const latlngs = wktPolygonToLatLngs(wktRes.data);
    updateBufferLayer(latlngs);
  } else {
    removeAllBufferLayers();
  }

  applySpatialResults(
    entries,
    'buffer',
    `${entries.length} entries within ${formatDistance(bufferMeters)} of “${source.title}”`
  );

  map.setView([source.lat, source.lng], Math.max(map.getZoom(), 10));
}

function updateBufferLayer(latlngs) {
  if (!latlngs || !latlngs.length) {
    removeAllBufferLayers();
    return;
  }
  if (bufferLayer) {
    bufferLayer.setLatLngs(latlngs);
    return;
  }
  bufferLayer = L.polygon(latlngs, {
    className: 'buffer-zone',
    interactive: false
  }).addTo(map);
}

function startProximityMode() {
  removeAllProximityCircles();
  const radiusKm = parseInt(document.getElementById('proximityRadiusSlider').value, 10);
  document.getElementById('proximityRadiusValue').textContent = radiusKm;
  syncProximityCircleToMapCenter();
  runProximityQuery();
}

// ============================================
// SPATIAL TOOL UI
// ============================================

document.getElementById('proximityBtn').addEventListener('click', () => {
  if (activeSpatialMode === 'proximity') {
    clearSpatialFilters();
    return;
  }
  clearSpatialOverlays('proximity');
  setActiveSpatialMode('proximity');
  startProximityMode();
});

document.getElementById('proximityRadiusSlider').addEventListener('input', () => {
  const radiusKm = parseInt(document.getElementById('proximityRadiusSlider').value, 10);
  document.getElementById('proximityRadiusValue').textContent = radiusKm;
  if (activeSpatialMode === 'proximity') {
    syncProximityCircleToMapCenter();
    scheduleProximityQuery(200);
  }
});

document.getElementById('geofenceBtn').addEventListener('click', () => {
  if (activeSpatialMode === 'geofence') {
    clearSpatialFilters();
    return;
  }
  setActiveSpatialMode('geofence');
  alert('Geofencing: use the polygon tool on the map (left toolbar). Draw any shape to find entries inside it.');
});

document.getElementById('bufferBtn').addEventListener('click', () => {
  if (activeSpatialMode === 'buffer') {
    clearSpatialFilters();
    return;
  }
  clearSpatialOverlays('buffer');
  setActiveSpatialMode('buffer');
});

document.getElementById('bufferRadiusSlider').addEventListener('input', () => {
  document.getElementById('bufferRadiusValue').textContent =
    document.getElementById('bufferRadiusSlider').value;
});

document.getElementById('applyBufferBtn').addEventListener('click', () => {
  const entryId = document.getElementById('bufferEntrySelect').value;
  if (!entryId) {
    alert('Create at least one journal entry first.');
    return;
  }
  const bufferKm = parseInt(document.getElementById('bufferRadiusSlider').value, 10);
  setActiveSpatialMode('buffer');
  performBufferFromEntry(entryId, bufferKm * 1000);
});

document.getElementById('clearSpatialBtn').addEventListener('click', clearSpatialFilters);

map.on('move', () => {
  if (activeSpatialMode === 'proximity') syncProximityCircleToMapCenter();
});

map.on('moveend', () => {
  if (activeSpatialMode === 'proximity') scheduleProximityQuery();
});

// ============================================
// INITIAL LOAD
// ============================================

loadEntries();
