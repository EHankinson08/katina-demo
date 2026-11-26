/* Katina Client-Side Deterministic Engine & Static Fallback Module.
   Mirrors src/katina/ops_estimator.py, separation.py, emergency.py, and Custom Verifier
   so GitHub Pages static builds have full flight tracking, Ops data badges, endurance-vs-ETE
   diversions, scenario injection, and Custom Verifier checks even without a Python backend. */
(function (global) {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;
  const EARTH_NM = 3440.065;

  const TYPE_PROFILES = {
    A320: { name: 'Airbus A320-200', cat: 'narrowbody', oew_kg: 42600, mtow_kg: 78000, max_payload_kg: 19900, max_fuel_kg: 19000, seats: 180, crew: 6, burn_kg_hr: 2450, cruise_kt: 450, reserve_min: 30, min_rwy_ft: 6000 },
    A321: { name: 'Airbus A321neo', cat: 'narrowbody', oew_kg: 49500, mtow_kg: 93500, max_payload_kg: 25000, max_fuel_kg: 23500, seats: 210, crew: 7, burn_kg_hr: 2750, cruise_kt: 455, reserve_min: 30, min_rwy_ft: 6800 },
    B738: { name: 'Boeing 737-800', cat: 'narrowbody', oew_kg: 41413, mtow_kg: 79016, max_payload_kg: 20800, max_fuel_kg: 20894, seats: 175, crew: 6, burn_kg_hr: 2520, cruise_kt: 453, reserve_min: 30, min_rwy_ft: 6200 },
    B38M: { name: 'Boeing 737 MAX 8', cat: 'narrowbody', oew_kg: 45070, mtow_kg: 82191, max_payload_kg: 20900, max_fuel_kg: 20730, seats: 178, crew: 6, burn_kg_hr: 2180, cruise_kt: 455, reserve_min: 30, min_rwy_ft: 6200 },
    A332: { name: 'Airbus A330-200', cat: 'widebody', oew_kg: 120600, mtow_kg: 242000, max_payload_kg: 49400, max_fuel_kg: 109185, seats: 260, crew: 11, burn_kg_hr: 5600, cruise_kt: 475, reserve_min: 45, min_rwy_ft: 7500 },
    B77W: { name: 'Boeing 777-300ER', cat: 'widebody', oew_kg: 167829, mtow_kg: 351533, max_payload_kg: 69800, max_fuel_kg: 145538, seats: 350, crew: 14, burn_kg_hr: 7800, cruise_kt: 485, reserve_min: 45, min_rwy_ft: 8200 },
    B789: { name: 'Boeing 787-9 Dreamliner', cat: 'widebody', oew_kg: 128850, mtow_kg: 254011, max_payload_kg: 52500, max_fuel_kg: 101323, seats: 290, crew: 11, burn_kg_hr: 5300, cruise_kt: 485, reserve_min: 45, min_rwy_ft: 7500 },
    E175: { name: 'Embraer E175', cat: 'regional', oew_kg: 21890, mtow_kg: 38790, max_payload_kg: 10200, max_fuel_kg: 9335, seats: 76, crew: 4, burn_kg_hr: 1350, cruise_kt: 430, reserve_min: 30, min_rwy_ft: 5000 },
    C17:  { name: 'Boeing C-17A Globemaster III', cat: 'heavy_mil', oew_kg: 128100, mtow_kg: 265350, max_payload_kg: 77519, max_fuel_kg: 108900, seats: 54, crew: 5, burn_kg_hr: 8400, cruise_kt: 450, reserve_min: 45, min_rwy_ft: 4000 },
    GLF5: { name: 'Gulfstream V', cat: 'bizjet', oew_kg: 21770, mtow_kg: 41050, max_payload_kg: 2950, max_fuel_kg: 18733, seats: 14, crew: 3, burn_kg_hr: 1580, cruise_kt: 465, reserve_min: 45, min_rwy_ft: 5000 },
    BE20: { name: 'Beechcraft King Air B200', cat: 'turboprop', oew_kg: 3755, mtow_kg: 5670, max_payload_kg: 1180, max_fuel_kg: 1653, seats: 9, crew: 2, burn_kg_hr: 340, cruise_kt: 280, reserve_min: 45, min_rwy_ft: 3000 },
    P28A: { name: 'Piper PA-28 Cherokee', cat: 'light_ga', oew_kg: 640, mtow_kg: 1055, max_payload_kg: 350, max_fuel_kg: 136, seats: 4, crew: 1, burn_kg_hr: 27, cruise_kt: 118, reserve_min: 45, min_rwy_ft: 2000 },
    C172: { name: 'Cessna 172 Skyhawk', cat: 'light_ga', oew_kg: 767, mtow_kg: 1157, max_payload_kg: 360, max_fuel_kg: 147, seats: 4, crew: 1, burn_kg_hr: 29, cruise_kt: 122, reserve_min: 45, min_rwy_ft: 1800 }
  };

  const AIRLINES = {
    AAL: ['AA', 'American Airlines', 'B738', true],
    UAL: ['UA', 'United Airlines', 'B738', true],
    DAL: ['DL', 'Delta Air Lines', 'A321', true],
    SWA: ['WN', 'Southwest Airlines', 'B738', true],
    JBU: ['B6', 'JetBlue Airways', 'A320', true],
    ASA: ['AS', 'Alaska Airlines', 'B38M', true],
    FFT: ['F9', 'Frontier Airlines', 'A320', true],
    NKS: ['NK', 'Spirit Airlines', 'A320', true],
    SKW: ['OO', 'SkyWest Airlines', 'E175', true],
    TAM: ['LA', 'LATAM Brasil', 'A320', true],
    LAN: ['LA', 'LATAM Airlines', 'B789', true],
    GLO: ['G3', 'GOL Linhas Aereas', 'B738', true],
    AZU: ['AD', 'Azul Brazilian Airlines', 'A320', true],
    BAW: ['BA', 'British Airways', 'A320', true],
    EZY: ['U2', 'easyJet', 'A320', true],
    RYR: ['FR', 'Ryanair', 'B738', true],
    VIR: ['VS', 'Virgin Atlantic', 'A332', true],
    DLH: ['LH', 'Lufthansa', 'A320', true],
    AFR: ['AF', 'Air France', 'A320', true],
    KLM: ['KL', 'KLM Royal Dutch Airlines', 'B738', true],
    UAE: ['EK', 'Emirates', 'B77W', true],
    QTR: ['QR', 'Qatar Airways', 'B77W', true],
    FDB: ['FZ', 'flydubai', 'B38M', true],
    THY: ['TK', 'Turkish Airlines', 'B738', true],
    SIA: ['SQ', 'Singapore Airlines', 'B77W', true],
    ANA: ['NH', 'All Nippon Airways', 'B789', true],
    JAL: ['JL', 'Japan Airlines', 'B789', true],
    QFA: ['QF', 'Qantas', 'B738', true],
    FDX: ['FX', 'FedEx Express', 'B77W', true],
    UPS: ['5X', 'UPS Airlines', 'B77W', true],
    TOW: ['OY', 'Omni Air / Charter', 'A332', true],
    RCH: ['MC', 'USAF Air Mobility', 'C17', false],
    MDI: ['MD', 'IAS Medical / King Air', 'BE20', false],
    TRO: ['TR', 'Special Ops / Executive', 'GLF5', false]
  };

  const KNOWN_FLIGHTS = {
    TAM3051: { type_code: 'A320', registration: 'PR-MYR', flight_number: 'LA3051', origin: 'SBSP', destination: 'SBRJ', airline_feed: true, pax: 162, crew: 6, cargo_kg: 2480, dg_flag: false, dg_summary: 'None (Nil NOTOC)', fuel_kg: 5420, payload_kg: 17870 },
    FDB3XU:  { type_code: 'B38M', registration: 'A6-FMS', flight_number: 'FZ308', origin: 'OMDB', destination: 'ORBI', airline_feed: true, pax: 154, crew: 6, cargo_kg: 3120, dg_flag: true, dg_summary: 'UN1845 Dry Ice (Class 9, 80 kg)', fuel_kg: 7850, payload_kg: 17750 },
    RCH9202: { type_code: 'C17', registration: '08-8192', flight_number: 'MC9202', origin: 'EGUN', destination: 'ETAR', airline_feed: false },
    N41606:  { type_code: 'P28A', registration: 'N41606', flight_number: 'N41606', origin: 'KDWH', destination: 'KSGR', airline_feed: false },
    MDI24:   { type_code: 'BE20', registration: 'G-NIAA', flight_number: 'MDI24', origin: 'EGAA', destination: 'EGGP', airline_feed: false },
    TOW2230: { type_code: 'A332', registration: 'N819AX', flight_number: 'OY2230', origin: 'EDDF', destination: 'TXKF', airline_feed: true, pax: 218, crew: 11, cargo_kg: 8640, dg_flag: false, dg_summary: 'None (Nil NOTOC)', fuel_kg: 41200, payload_kg: 29350 },
    TRON11:  { type_code: 'GLF5', registration: 'N511TR', flight_number: 'TRON11', origin: 'KTUS', destination: 'KDMA', airline_feed: false }
  };

  const CHECKLISTS = {
    general_emergency: [
      'Determine the nature of the emergency; apply the matching checklist.',
      'Obtain/confirm: aircraft identification and type, nature of emergency, pilot intentions.',
      'Obtain when time permits: fuel remaining (in time), souls on board, position and altitude.',
      'Provide priority handling; coordinate with supervisor, adjacent sectors, and ARFF per directives.'
    ],
    lost_comms: [
      'Attempt contact on alternate frequencies, guard (121.5), adjacent sectors, and company/ACARS relay.',
      'Expect pilot to follow published lost-communications route/altitude procedures.',
      'Protect expected approach path and altitudes; sequence conflicting traffic away.'
    ],
    unlawful_interference: [
      'HIGH LEVEL ONLY: follow facility security and unlawful-interference directives.',
      'Avoid drawing attention on frequency; notify supervisor and designated authorities immediately.'
    ],
    rapid_descent: [
      'Verify whether descent is intentional emergency descent or uncontrolled.',
      'Clear airspace below and ahead; pass local altimeter and minimum safe altitudes.'
    ]
  };

  const US_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

  function fnvHash(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function detInt(seed, lo, hi) {
    return lo + (fnvHash(seed) % Math.max(1, hi - lo + 1));
  }

  function haversineNm(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_NM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * DEG2RAD, p2 = lat2 * DEG2RAD, dl = (lon2 - lon1) * DEG2RAD;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
  }

  function destination(lat, lon, brgDeg, distNm) {
    const d = distNm / EARTH_NM;
    const b = brgDeg * DEG2RAD;
    const p1 = lat * DEG2RAD, l1 = lon * DEG2RAD;
    const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
    const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
    return [p2 * RAD2DEG, (((l2 * RAD2DEG) + 540) % 360) - 180];
  }

  function circlePolygon(lat, lon, radiusNm, n = 28) {
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const [la, lo] = destination(lat, lon, (360 * i) / n, radiusNm);
      pts.push([+lo.toFixed(5), +la.toFixed(5)]);
    }
    return pts;
  }

  function decodeUsN(icaoInt) {
    let offset = icaoInt - 0xa00001;
    if (offset < 0 || offset >= 915399) return null;
    const d1 = Math.floor(offset / 101711) + 1;
    let rem = offset % 101711;
    let out = 'N' + d1;
    if (rem === 0) return out;
    rem -= 1;
    if (rem < 600) return out + US_CHARS[Math.floor(rem / 25)] + (rem % 25 > 0 ? US_CHARS[(rem % 25) - 1] : '');
    rem -= 600;
    out += Math.floor(rem / 10111);
    rem = rem % 10111;
    if (rem === 0) return out;
    rem -= 1;
    if (rem < 600) return out + US_CHARS[Math.floor(rem / 25)] + (rem % 25 > 0 ? US_CHARS[(rem % 25) - 1] : '');
    rem -= 600;
    out += Math.floor(rem / 951);
    rem = rem % 951;
    if (rem === 0) return out;
    rem -= 1;
    if (rem < 600) return out + US_CHARS[Math.floor(rem / 25)] + (rem % 25 > 0 ? US_CHARS[(rem % 25) - 1] : '');
    rem -= 600;
    out += Math.floor(rem / 35);
    rem = rem % 35;
    if (rem === 0) return out;
    rem -= 1;
    return rem < 24 ? out + US_CHARS[rem] : out + String(rem - 24);
  }

  function icao24ToRegistration(icao24, callsign) {
    const cs = String(callsign || '').trim().toUpperCase();
    if (KNOWN_FLIGHTS[cs]) return KNOWN_FLIGHTS[cs].registration;
    if (cs.startsWith('N') && cs.length >= 4 && /\d/.test(cs[1])) return cs;
    const hx = String(icao24 || '').trim().toLowerCase().replace(/^~/, '');
    if (/^[0-9a-f]{6}$/.test(hx)) {
      const us = decodeUsN(parseInt(hx, 16));
      if (us) return us;
      const seed = fnvHash(hx);
      const ch = (n) => US_CHARS[n % US_CHARS.length] || 'X';
      const s3 = ch(seed) + ch(seed >> 5) + ch(seed >> 10);
      const s4 = s3 + ch(seed >> 15);
      const p2 = hx.slice(0, 2);
      if (['40', '41', '42', '43'].includes(p2)) return 'G-' + s4;
      if (p2 === 'e4') return 'PR-' + s3;
      if (p2 === '89') return 'A6-' + s3;
      if (['38', '39', '3a', '3b'].includes(p2)) return 'F-G' + s3;
      if (['3c', '3d'].includes(p2)) return 'D-A' + s3;
      if (['c0', 'c1', 'c2', 'c3'].includes(p2)) return 'C-F' + s3;
      if (p2 === '7c') return 'VH-' + s3;
    }
    return cs || hx.toUpperCase();
  }

  function resolveIdentity(ac) {
    const cs = String(ac.label || ac.callsign || ac.icao24 || '').trim().toUpperCase();
    const known = KNOWN_FLIGHTS[cs] || {};
    const prefix = cs.length >= 4 && /^[A-Z]{3}$/.test(cs.slice(0, 3)) ? cs.slice(0, 3) : '';
    const al = AIRLINES[prefix];
    const [iata, airlineName, defType, hasOps] = al || ['', '', '', false];
    let fnum = known.flight_number || (iata && cs.length > 3 ? iata + cs.slice(3) : cs);
    let tc = String(ac.type_code || known.type_code || defType || '').toUpperCase();
    if (!tc) {
      const alt = ac.alt || ac.alt_ft || 0;
      const gs = ac.gs || ac.gs_kt || 0;
      if (cs.startsWith('N') && gs < 180 && alt < 14000) tc = 'P28A';
      else if (gs > 465 && alt >= 33000) tc = 'B789';
      else if (gs > 350 || alt >= 21000) tc = 'A320';
      else if (gs > 210) tc = 'E175';
      else tc = 'C172';
    }
    const prof = TYPE_PROFILES[tc] || TYPE_PROFILES.A320;
    return {
      callsign: cs,
      icao24: ac.icao || ac.icao24 || '',
      registration: ac.registration || known.registration || icao24ToRegistration(ac.icao || ac.icao24, cs),
      flight_number: ac.flight_number || fnum,
      airline_icao: prefix || null,
      airline_iata: iata || null,
      airline_name: airlineName || (prof.cat === 'heavy_mil' ? 'Military / State' : prof.cat === 'light_ga' ? 'General Aviation' : 'Operator'),
      type_code: tc,
      type_name: prof.name,
      category: prof.cat,
      origin: known.origin || null,
      destination: known.destination || null,
      has_airline_feed: known.airline_feed !== undefined ? known.airline_feed : hasOps
    };
  }

  function computeTrajectoryCone(ac, horizonS = 300, steps = 6) {
    const lat = ac.lat, lon = ac.lon;
    const gs = ac.gs ?? ac.gs_kt ?? 0;
    const trk = ac.trk ?? ac.track_deg;
    const alt0 = ac.alt ?? ac.alt_ft ?? 0;
    const vr = ac.vr ?? ac.vrate_fpm ?? 0;
    if (ac.gnd || ac.on_ground || !gs || gs < 25 || trk == null) {
      return { points: [[+lon.toFixed(5), +lat.toFixed(5), Math.round(alt0)]], cone: [], horizon_s: horizonS };
    }
    const pts = [[+lon.toFixed(5), +lat.toFixed(5), Math.round(alt0)]];
    const left = [[+lon.toFixed(5), +lat.toFixed(5)]];
    const right = [];
    for (let k = 1; k <= steps; k++) {
      const t = (horizonS * k) / steps;
      const dist = gs * (t / 3600);
      const altK = Math.max(0, alt0 + vr * (t / 60));
      const [cla, clo] = destination(lat, lon, trk, dist);
      pts.push([+clo.toFixed(5), +cla.toFixed(5), Math.round(altK)]);
      const spread = 7.5 + 5.5 * (t / Math.max(60, horizonS));
      const [lla, llo] = destination(lat, lon, (trk - spread + 360) % 360, dist * 1.08);
      const [rla, rlo] = destination(lat, lon, (trk + spread) % 360, dist * 1.08);
      left.push([+llo.toFixed(5), +lla.toFixed(5)]);
      right.push([+rlo.toFixed(5), +rla.toFixed(5)]);
    }
    const tip = [];
    const distTip = gs * (horizonS / 3600) * 1.10;
    for (let j = 1; j < 5; j++) {
      const ang = -13 + (26 * j) / 5;
      const [tla, tlo] = destination(lat, lon, (trk + ang + 360) % 360, distTip);
      tip.push([+tlo.toFixed(5), +tla.toFixed(5)]);
    }
    return {
      points: pts,
      cone: left.concat(tip, right.reverse(), [[+lon.toFixed(5), +lat.toFixed(5)]]),
      horizon_s: horizonS
    };
  }

  function fmtHm(min) {
    const m = Math.max(0, Math.round(min));
    return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
  }

  function estimateOpsData(ac, mode = 'replay', elapsedS = 0, ovr = null) {
    const ident = resolveIdentity(ac);
    const prof = TYPE_PROFILES[ident.type_code] || TYPE_PROFILES.A320;
    const known = KNOWN_FLIGHTS[ident.callsign] || {};
    const o = ovr || {};
    const feed = Boolean(o.airline_feed) || ((mode === 'replay' || mode === 'scenario') && ident.has_airline_feed);
    const seed = `${ident.icao24}:${ident.callsign}`;

    const alt = ac.alt ?? ac.alt_ft ?? 0;
    const gs = ac.gs ?? ac.gs_kt ?? 0;
    const vr = ac.vr ?? ac.vrate_fpm ?? 0;
    const onGnd = Boolean(ac.gnd ?? ac.on_ground);
    let phase = 0.14;
    if (!onGnd) {
      const altF = Math.max(0.68, 1.18 - 0.000011 * Math.min(alt, 41000));
      const clbF = vr > 800 ? 1.35 : (vr < -800 ? 0.58 : 1.0);
      const spdR = gs > 20 ? Math.max(0.65, Math.min(1.25, gs / Math.max(90, prof.cruise_kt))) : 0.85;
      phase = altF * clbF * (0.5 + 0.5 * spdR);
    }
    const leak = o.burn_multiplier || 1.0;
    const estBurn = Math.max(12, Math.round(prof.burn_kg_hr * phase * leak));

    const lf = detInt(seed + ':lf', 64, 94) / 100;
    const estPax = Math.max(0, Math.round((prof.seats - (prof.seats <= 4 ? 1 : 0)) * lf));
    const estCargo = Math.round(prof.max_payload_kg * (detInt(seed + ':cg', 10, 28) / 100));

    let paxField, cargoField, dgField, fobField, burnField, wtField;
    if (feed || o.pax_count !== undefined) {
      const px = o.pax_count ?? known.pax ?? estPax;
      const cr = o.crew_count ?? known.crew ?? prof.crew;
      paxField = { pax_count: px, crew_count: cr, souls_on_board: px + cr, display: `${px} pax + ${cr} crew (${px + cr} SOB)`, source: 'Airline feed', uncertainty: null };
    } else {
      const u = Math.max(1, Math.round(prof.seats * 0.15));
      paxField = { pax_count: estPax, crew_count: prof.crew, souls_on_board: estPax + prof.crew, display: `~${estPax} pax + ${prof.crew} crew (±${u} pax)`, source: 'Estimate', uncertainty: `±${u} pax` };
    }

    if (feed || o.cargo_kg !== undefined) {
      const cg = o.cargo_kg ?? known.cargo_kg ?? estCargo;
      cargoField = { cargo_kg: cg, display: `${cg.toLocaleString()} kg`, source: 'Airline feed', uncertainty: null };
    } else {
      const u = Math.max(25, Math.round(estCargo * 0.25 / 10) * 10);
      cargoField = { cargo_kg: estCargo, display: `${estCargo.toLocaleString()} kg (±${u.toLocaleString()} kg)`, source: 'Estimate', uncertainty: `±${u.toLocaleString()} kg` };
    }

    if (feed || o.dg_flag !== undefined) {
      const dgf = o.dg_flag !== undefined ? Boolean(o.dg_flag) : (known.dg_flag !== undefined ? known.dg_flag : detInt(seed + ':dg', 1, 100) <= 18);
      const dgs = o.dg_summary || known.dg_summary || (dgf ? 'UN3481 Lithium-ion batteries (Class 9)' : 'None (Nil NOTOC)');
      dgField = { flag: dgf, summary: dgs, display: dgf ? `YES · ${dgs}` : 'NO · Nil NOTOC', source: 'Airline feed', uncertainty: null };
    } else {
      dgField = { flag: false, summary: 'No NOTOC telemetry; verify with pilot/dispatch', display: 'Unknown (0% confirmed · ±unverified)', source: 'Estimate', uncertainty: '±unverified (no NOTOC feed)' };
    }

    const fFrac = (ac.em === 'minfuel' || o.low_fuel) ? 0.13 : detInt(seed + ':fob', 34, 68) / 100;
    const initFuel = o.fuel_kg ?? known.fuel_kg ?? Math.round(prof.max_fuel_kg * fFrac);
    const fobKg = Math.max(20, Math.round(initFuel - (estBurn / 3600) * Math.max(0, elapsedS)));
    const pct = Math.round((100 * fobKg) / Math.max(1, prof.max_fuel_kg));

    if (feed || o.fuel_kg !== undefined) {
      fobField = { fuel_kg: fobKg, max_fuel_kg: prof.max_fuel_kg, pct, display: `${fobKg.toLocaleString()} kg (${pct}% cap)`, source: 'Airline feed', uncertainty: null };
    } else {
      const u = Math.max(15, Math.round(fobKg * 0.18));
      fobField = { fuel_kg: fobKg, max_fuel_kg: prof.max_fuel_kg, pct, display: `${fobKg.toLocaleString()} kg (±${u.toLocaleString()} kg)`, source: 'Estimate', uncertainty: `±${u.toLocaleString()} kg (±18%)` };
    }

    const acarsFf = feed && ['A320', 'A321', 'B38M', 'A332', 'B77W', 'B789'].includes(ident.type_code);
    if (acarsFf) {
      burnField = { burn_kg_hr: estBurn, display: `${estBurn.toLocaleString()} kg/h`, source: 'Airline feed', uncertainty: null };
    } else {
      const u = Math.max(4, Math.round(estBurn * 0.12));
      burnField = { burn_kg_hr: estBurn, display: `${estBurn.toLocaleString()} kg/h (±${u.toLocaleString()} kg/h)`, source: 'Estimate', uncertainty: `±${u.toLocaleString()} kg/h (±12%)` };
    }

    const payloadKg = o.payload_kg ?? known.payload_kg ?? Math.min(prof.max_payload_kg, paxField.souls_on_board * 95 + cargoField.cargo_kg);
    const towKg = Math.round(prof.oew_kg + payloadKg + initFuel);
    if (feed || o.payload_kg !== undefined) {
      wtField = { payload_kg: payloadKg, takeoff_weight_kg: towKg, mtow_kg: prof.mtow_kg, display: `Payload ${payloadKg.toLocaleString()} kg · TOW ${towKg.toLocaleString()} kg`, source: 'Airline feed', uncertainty: null };
    } else {
      const u = Math.max(40, Math.round(towKg * 0.08 / 50) * 50);
      wtField = { payload_kg: payloadKg, takeoff_weight_kg: towKg, mtow_kg: prof.mtow_kg, display: `Payload ${payloadKg.toLocaleString()} kg · TOW ${towKg.toLocaleString()} kg (±${u.toLocaleString()} kg)`, source: 'Estimate', uncertainty: `±${u.toLocaleString()} kg (±8%)` };
    }

    const cruiseEqBurn = Math.max(12, 0.65 * estBurn + 0.35 * prof.burn_kg_hr * leak);
    const dryMin = Math.max(1, Math.round((fobKg / cruiseEqBurn) * 60));
    const rsvMin = Math.max(0, dryMin - prof.reserve_min);
    const relU = Math.hypot(fobField.source === 'Airline feed' ? 0.03 : 0.18, acarsFf ? 0.08 : 0.14);
    const endUnc = Math.max(3, Math.round(dryMin * relU));
    const endField = {
      dry_tanks_min: dryMin,
      to_reserve_min: rsvMin,
      reserve_policy_min: prof.reserve_min,
      uncertainty_min: endUnc,
      display: `${fmtHm(rsvMin)} to rsv / ${fmtHm(dryMin)} dry (±${endUnc}m)`,
      source: 'Estimate',
      uncertainty: `±${endUnc} min`
    };

    return {
      callsign: ident.callsign,
      icao24: ident.icao24,
      aircraft_type: ident.type_code,
      aircraft_name: ident.type_name,
      min_runway_ft: prof.min_rwy_ft,
      pii_included: false,
      fields: {
        weights: wtField,
        passengers: paxField,
        cargo: cargoField,
        dangerous_goods: dgField,
        fuel_on_board: fobField,
        burn_rate: burnField,
        endurance: endField
      }
    };
  }

  function rankDiversionsStatic(ac, airportsList, metars, opsData, limit = 5) {
    if (!airportsList || !airportsList.length) return [];
    const ops = opsData || estimateOpsData(ac);
    const minRwy = Math.min(6500, ops.min_runway_ft || 5000);
    const lat = ac.lat, lon = ac.lon;
    const cands = [];
    for (const ap of airportsList) {
      if (Math.abs(ap.lat - lat) * 60 > 420) continue;
      const d = haversineNm(lat, lon, ap.lat, ap.lon);
      if (d > 420) continue;
      const rws = (ap.runways || []).filter(r => !r.closed && r.length_ft >= minRwy);
      if (!rws.length) continue;
      const longest = rws.reduce((a, b) => (a.length_ft >= b.length_ft ? a : b));
      cands.push({ ap, d: +d.toFixed(1), longest });
    }
    cands.sort((a, b) => (a.d - (a.ap.tier === 1 ? 5 : 0)) - (b.d - (b.ap.tier === 1 ? 5 : 0)));
    const end = ops.fields.endurance;
    const dryMin = end.dry_tanks_min;
    const rsvMin = end.to_reserve_min;
    const uncMin = end.uncertainty_min || 0;
    const gs = Math.max(95, ac.gs ?? ac.gs_kt ?? 240);
    const alt = ac.alt ?? ac.alt_ft;
    const glideNm = alt != null ? Math.max(0, (alt * 15) / 6076.12) : null;

    return cands.slice(0, limit).map(({ ap, d, longest }) => {
      const m = (metars || {})[ap.ident];
      let bestEnd = longest.ends && longest.ends[0] ? longest.ends[0] : null;
      const eteMin = +((d / gs) * 60 + 4).toFixed(1);
      const marginRsv = +(rsvMin - eteMin).toFixed(1);
      const marginDry = +(dryMin - eteMin).toFixed(1);
      let fuelStatus = 'feasible';
      let fuelLabel = `FEASIBLE (+${Math.round(marginRsv)}m above rsv)`;
      if (eteMin > dryMin) {
        fuelStatus = 'insufficient';
        fuelLabel = `EXCEEDS ENDURANCE (${Math.round(marginDry)}m vs dry)`;
      } else if (eteMin > rsvMin - uncMin * 0.5) {
        fuelStatus = 'reserve_margin';
        fuelLabel = `TIGHT / USES RESERVE (+${Math.round(marginDry)}m to dry)`;
      }
      return {
        ident: ap.ident,
        name: ap.name,
        lat: ap.lat,
        lon: ap.lon,
        distance_nm: d,
        bearing_deg: Math.round(bearingDeg(lat, lon, ap.lat, ap.lon)),
        longest_runway_ft: longest.length_ft,
        ete_min: eteMin,
        endurance_to_reserve_min: rsvMin,
        endurance_dry_tanks_min: dryMin,
        endurance_uncertainty_min: uncMin,
        endurance_source: end.source,
        margin_to_reserve_min: marginRsv,
        margin_to_dry_min: marginDry,
        fuel_status: fuelStatus,
        fuel_status_label: fuelLabel,
        within_glide: glideNm != null && d <= glideNm,
        metar: m ? m.raw : null,
        best_runway: bestEnd ? { runway: bestEnd.ident, length_ft: longest.length_ft, headwind_kt: 0, crosswind_kt: 0 } : null
      };
    });
  }

  async function sha256Hex(str) {
    if (global.crypto && global.crypto.subtle) {
      const buf = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return fnvHash(str).toString(16).padStart(64, '0');
  }

  global.KatinaStatic = {
    TYPE_PROFILES,
    AIRLINES,
    KNOWN_FLIGHTS,
    CHECKLISTS,
    haversineNm,
    bearingDeg,
    destination,
    circlePolygon,
    icao24ToRegistration,
    resolveIdentity,
    computeTrajectoryCone,
    estimateOpsData,
    rankDiversionsStatic,
    sha256Hex,
    fmtHm
  };
})(window);
