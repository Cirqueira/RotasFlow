/* RotasFlow — configuração de conexão com o Supabase */
window.RF = window.RF || {};

RF.config = {
  SUPABASE_URL: 'https://rfexfqcdhujhykaynzrp.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_RM1yXIBt1T48Y2w6POOs7Q_9qR0Is9P',
  BUCKET_NAME: 'rotasflow-files',
  OSM_TILE_URL: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  NOMINATIM_URL: 'https://nominatim.openstreetmap.org',
  VIACEP_URL: 'https://viacep.com.br/ws',
  OSRM_URL: 'https://router.project-osrm.org/route/v1/driving',
  APP_NAME: 'RotasFlow'
};

RF.state = { session: null, profile: null, motorista: null };
RF.pages = {};
