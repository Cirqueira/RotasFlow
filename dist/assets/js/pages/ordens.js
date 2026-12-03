/* RotasFlow — ordens de serviço */
(function () {
  const U = RF.utils;
  const sb = RF.supabase;
  const geo = RF.geo;
  const BUCKET = RF.config.BUCKET_NAME;
  const CATEGORIAS = ['Combustível', 'Refeição', 'Pedágio', 'Estacionamento', 'Outros'];
  const STATUS_OPTIONS = ['Solicitada', 'Em Andamento', 'Concluída', 'Cancelada'];

  const SELECT = `
    id, cliente_id, solicitante_tipo, solicitante_id, km_total_rotas, motorista_id, veiculo_id, tipo_servico_id, status, data_hora,
    origem, destino, passageiro_carga, observacoes,
    km_inicial, km_final, km_total, data_inicio, data_fim,
    valor_cliente, valor_repasse, criado_em,
    clientes (id, razao_social_nome, cnpj_cpf, contato_whatsapp, empresa_id, endereco, cep, latitude, longitude),
    empresas (id, razao_social_nome, cnpj_cpf, contato_whatsapp, endereco, cep, latitude, longitude),
    motoristas (id, nome, email, chave_pix, tipo, endereco, cep, latitude, longitude),
    veiculos (id, placa, modelo, marca),
    tipos_servico (id, nome),
    ordem_servico_rotas (id, sequencia, origem, destino, km),
    anexos_ordem_servico (id, url_arquivo, nome_arquivo, enviado_em),
    gastos_servico (id, categoria, valor, observacao, data_gasto, criado_em, comprovantes_gasto (id, url_arquivo, nome_arquivo))`;

  let filters = { search: '', status: '', motorista: '', cliente: '', start: '', end: '' };
  let cache = [];
  let lookups = { clientes: [], empresas: [], motoristas: [], veiculos: [], tipos: [] };
  let containerRef = null;

  function financeTotals(order) {
    const gastos = U.sum(order.gastos_servico, (g) => g.valor);
    const cliente = Number(order.valor_cliente || 0);
    const repasse = Number(order.valor_repasse || 0);
    return { gastos, cliente, repasse, lucro: cliente - (repasse + gastos) };
  }

  function totalRouteKm(order) {
    if (order.km_total_rotas !== undefined && order.km_total_rotas !== null && order.km_total_rotas !== '') {
      return Number(order.km_total_rotas);
    }
    const rotas = order.ordem_servico_rotas || [];
    return rotas.length ? U.sum(rotas, (r) => r.km) : null;
  }

  function optionList(items, selected, labelFn, valueFn = (i) => i.id) {
    return items
      .map((i) => {
        const value = valueFn(i);
        return `<option value="${value}" ${String(selected) === String(value) ? 'selected' : ''}>${U.escape(labelFn(i))}</option>`;
      })
      .join('');
  }

  function prefixedEntityOptions(items, selected, prefix) {
    return (items || [])
      .map((i) => {
        const value = prefix + ':' + i.id;
        const inactive = i.ativo === false ? ' (Inativo)' : '';
        return `<option value="${value}" ${String(selected) === value ? 'selected' : ''}>${U.escape(i.razao_social_nome + inactive)}</option>`;
      })
      .join('');
  }

  function solicitanteOptions(selected, emptyLabel = 'Selecione o solicitante') {
    return `<option value="">${U.escape(emptyLabel)}</option>` +
      `<optgroup label="Empresas">${prefixedEntityOptions(lookups.empresas, selected, 'empresa')}</optgroup>` +
      `<optgroup label="Clientes">${prefixedEntityOptions(lookups.clientes, selected, 'cliente')}</optgroup>`;
  }

  function entitySelectOptions(items, selected, prefix) {
    return `<option value="">Nenhum</option>` + prefixedEntityOptions(items, selected, prefix);
  }

  function routeSourceOptions(selected) {
    const opt = (prefix, id, label) => {
      const value = prefix + ':' + id;
      return `<option value="${value}" ${String(selected) === value ? 'selected' : ''}>${U.escape(label)}</option>`;
    };
    return '<option value="livre">Endereço livre</option>' +
      `<optgroup label="Motoristas">${(lookups.motoristas || []).map((m) => opt('motorista', m.id, m.nome + (m.ativo === false ? ' (Inativo)' : ''))).join('')}</optgroup>` +
      `<optgroup label="Clientes">${(lookups.clientes || []).map((c) => opt('cliente', c.id, c.razao_social_nome + (c.ativo === false ? ' (Inativo)' : ''))).join('')}</optgroup>` +
      `<optgroup label="Empresas">${(lookups.empresas || []).map((e) => opt('empresa', e.id, e.razao_social_nome + (e.ativo === false ? ' (Inativo)' : ''))).join('')}</optgroup>`;
  }

  function sourceValueFromText(text) {
    const value = String(text || '').trim().toLowerCase();
    if (!value) return 'livre';
    const groups = [
      ['motorista', lookups.motoristas || [], (i) => i.nome],
      ['cliente', lookups.clientes || [], (i) => i.razao_social_nome],
      ['empresa', lookups.empresas || [], (i) => i.razao_social_nome]
    ];
    for (const [prefix, list, nameFn] of groups) {
      const found = list.find((i) => {
        const endereco = String(i.endereco || '').trim().toLowerCase();
        const nome = String(nameFn(i) || '').trim().toLowerCase();
        return value === endereco || value === nome;
      });
      if (found) return prefix + ':' + found.id;
    }
    return 'livre';
  }

  function routeEndpointLabel(sourceValue, text) {
    const [prefix, idRaw] = String(sourceValue || '').split(':');
    const id = Number(idRaw);
    if (idRaw !== '' && Number.isFinite(id)) {
      const lists = { motorista: lookups.motoristas, cliente: lookups.clientes, empresa: lookups.empresas };
      const entity = (lists[prefix] || []).find((i) => Number(i.id) === id);
      if (entity) return prefix === 'motorista' ? (entity.nome || '—') : (entity.razao_social_nome || '—');
    }
    return String(text || '').trim() || '—';
  }

  function routeDisplayLabel(route, index) {
    const origem = routeEndpointLabel(
      route.origem_source || sourceValueFromText(route.origem),
      route.origem
    );
    const destino = routeEndpointLabel(
      route.destino_source || sourceValueFromText(route.destino),
      route.destino
    );
    return `ROTA ${Number(route.sequencia || index + 1)} → ${origem} → ${destino}`;
  }

  function entityLabel(entity) {
    return entity ? entity.razao_social_nome : '—';
  }

  function veiculoLabel(veiculo) {
    if (!veiculo) return '—';
    return [veiculo.marca, veiculo.modelo].filter(Boolean).join(' ') || '—';
  }

  function solicitanteTipo(order) {
    if (order.solicitante_tipo === 'empresa' || order.solicitante_tipo === 'cliente') return order.solicitante_tipo;
    return order.cliente_id ? 'cliente' : null;
  }

  function solicitanteEntity(order) {
    const tipo = solicitanteTipo(order);
    if (tipo === 'empresa') return order.empresas || null;
    if (tipo === 'cliente') {
      if (order.solicitante_id && order.cliente_id && Number(order.solicitante_id) !== Number(order.cliente_id)) {
        return (lookups.clientes || []).find((c) => Number(c.id) === Number(order.solicitante_id)) || null;
      }
      return order.clientes || null;
    }
    return null;
  }

  function solicitanteLabel(order) {
    return entityLabel(solicitanteEntity(order));
  }

  function routeEntityLabel(id, list) {
    const item = (list || []).find((i) => Number(i.id) === Number(id));
    return item ? item.razao_social_nome : '—';
  }

  async function loadRotas(osId) {
    const { data, error } = await sb
      .from('ordem_servico_rotas')
      .select('*')
      .eq('ordem_servico_id', osId)
      .order('sequencia', { ascending: true });
    if (error) throw error;
    return (data || []).map((r, i) => ({ ...r, sequencia: i + 1 }));
  }

  async function loadLookups() {
    const [clientes, empresas, motoristas, veiculos, tipos] = await Promise.all([
      sb.from('clientes').select('id, razao_social_nome, cnpj_cpf, empresa_id, endereco, cep, latitude, longitude, ativo').order('razao_social_nome'),
      sb.from('empresas').select('id, razao_social_nome, cnpj_cpf, endereco, cep, latitude, longitude, ativo').order('razao_social_nome'),
      sb.from('motoristas').select('id, nome, email, tipo, endereco, cep, latitude, longitude, ativo').order('nome'),
      sb.from('veiculos').select('id, marca, modelo, placa').order('placa'),
      sb.from('tipos_servico').select('id, nome').order('nome')
    ]);
    lookups = {
      clientes: clientes.data || [],
      empresas: empresas.data || [],
      motoristas: motoristas.data || [],
      veiculos: veiculos.data || [],
      tipos: tipos.data || []
    };
  }

  function buildQuery() {
    let query = sb.from('ordens_servico').select(SELECT).order('data_hora', { ascending: false });

    if (RF.auth.isMotorista()) {
      const motoristaId = RF.app.getMotoristaId();
      if (!motoristaId) return null;
      query = query.eq('motorista_id', motoristaId);
    } else if (filters.motorista) {
      query = query.eq('motorista_id', Number(filters.motorista));
    }

    if (filters.status) query = query.eq('status', filters.status);
    if (filters.cliente) {
      const [tipo, idRaw] = String(filters.cliente).split(':');
      const id = Number(idRaw);
      if ((tipo === 'cliente' || tipo === 'empresa') && Number.isFinite(id)) {
        if (tipo === 'empresa') {
          query = query.eq('solicitante_tipo', 'empresa').eq('solicitante_id', id);
        } else {
          query = query.or(`and(solicitante_tipo.eq.cliente,solicitante_id.eq.${id}),and(solicitante_tipo.is.null,cliente_id.eq.${id})`);
        }
      }
    }
    if (filters.start) query = query.gte('data_hora', U.startOfDayISO(filters.start));
    if (filters.end) query = query.lte('data_hora', U.endOfDayISO(filters.end));

    const term = filters.search.trim().replace(/[,()%]/g, ' ').trim();
    if (term) {
      const parts = [`origem.ilike.%${term}%`, `destino.ilike.%${term}%`, `passageiro_carga.ilike.%${term}%`];
      if (/^\d+$/.test(term)) parts.push(`id.eq.${term}`);
      query = query.or(parts.join(','));
    }

    return query;
  }

  function rowsHtml(data) {
    const canManage = RF.auth.canManage();

    if (!data.length) {
      return `<tr><td colspan="9">${RF.ui.empty({
        title: 'Nenhuma ordem de serviço encontrada',
        message: 'Ajuste os filtros ou crie uma nova ordem de serviço.',
        action: canManage ? '<button type="button" class="btn-primary" data-new>Nova OS</button>' : ''
      })}</td></tr>`;
    }

    return data
      .map((o) => {
        const totalKm = totalRouteKm(o);
        return `
        <tr>
          <td class="whitespace-nowrap font-bold text-slate-700">#${o.id}</td>
          <td class="whitespace-nowrap">${U.dateTime(o.data_hora)}</td>
          <td class="max-w-[170px] truncate">${U.escape(solicitanteLabel(o))}</td>
          <td class="max-w-[230px]">
            <span class="block truncate font-medium text-slate-700">${(o.ordem_servico_rotas || []).length ? `${(o.ordem_servico_rotas || []).length} rota(s)` : U.escape(o.origem)}</span>
            <span class="block truncate text-xs text-slate-400">${(o.ordem_servico_rotas || []).length ? U.escape(`${(o.ordem_servico_rotas || []).map((r) => r.origem).join(' → ')} → ${(o.ordem_servico_rotas || []).slice(-1)[0].destino}`) : `→ ${U.escape(o.destino)}`}</span>
          </td>
          <td class="max-w-[130px] truncate">${U.escape(o.motoristas ? o.motoristas.nome : 'A definir')}</td>
          <td class="hidden whitespace-nowrap text-xs text-slate-600 lg:table-cell">${U.escape(veiculoLabel(o.veiculos))}</td>
          <td>${U.statusBadge(o.status)}</td>
          <td class="whitespace-nowrap font-semibold text-slate-800">${totalKm === null ? '—' : `${U.number(totalKm, 2)} km`}</td>
          <td class="text-right">
            <div class="flex justify-end gap-1">
              <button type="button" class="btn-icon" data-detail="${o.id}" title="Detalhes">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.964-7.178Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"/></svg>
              </button>
              <button type="button" class="btn-icon" data-edit="${o.id}" title="Editar">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Z"/></svg>
              </button>
              ${canManage ? `<button type="button" class="btn-icon danger" data-del="${o.id}" title="Excluir">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/></svg>
              </button>` : ''}
            </div>
          </td>
        </tr>`;
      })
      .join('');
  }

  async function load() {
    const tbody = document.getElementById('ordens-tbody');
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="9"><div class="space-y-2 p-2">${'<div class="skeleton h-8"></div>'.repeat(5)}</div></td></tr>`;

    if (RF.auth.isMotorista() && !RF.app.getMotoristaId()) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-sm text-amber-700">Seu usuário ainda não está vinculado a um cadastro de motorista. Fale com o administrador.</td></tr>`;
      return;
    }

    const query = buildQuery();
    if (!query) return;

    const { data, error } = await query;
    if (error) {
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-sm text-rose-600">${U.escape(U.errorMessage(error))}</td></tr>`;
      return;
    }

    cache = data || [];
    tbody.innerHTML = rowsHtml(cache);
    bindRows(tbody);

    const countEl = document.getElementById('ordens-count');
    if (countEl) countEl.textContent = `${cache.length} ordem(ns) encontrada(s)`;
  }

  async function refreshList() {
    if (document.getElementById('ordens-tbody')) {
      await load();
    } else {
      RF.app.refresh();
    }
  }

  function bindRows(scope) {
    scope.querySelectorAll('[data-detail]').forEach((btn) =>
      btn.addEventListener('click', () => openDetail(Number(btn.getAttribute('data-detail'))))
    );
    scope.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = cache.find((o) => String(o.id) === btn.getAttribute('data-edit'));
        if (row) openForm(row);
      });
    });
    scope.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = cache.find((o) => String(o.id) === btn.getAttribute('data-del'));
        if (row) remove(row);
      });
    });
    scope.querySelectorAll('[data-new]').forEach((btn) => btn.addEventListener('click', () => openForm()));
  }

  /* ============ Uploads ============ */
  async function uploadFiles(files, folder) {
    const result = [];
    for (const file of files) {
      const ext = (file.name.split('.').pop() || 'bin').toLowerCase();
      const path = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 9)}.${ext}`;
      const { error } = await sb.storage.from(BUCKET).upload(path, file, {
        cacheControl: '3600',
        upsert: false,
        contentType: file.type || undefined
      });
      if (error) throw error;
      const { data } = sb.storage.from(BUCKET).getPublicUrl(path);
      result.push({ url: data.publicUrl, nome_arquivo: file.name });
    }
    return result;
  }

  async function removeStorageFile(url) {
    try {
      const marker = `/object/public/${BUCKET}/`;
      const idx = String(url).indexOf(marker);
      if (idx < 0) return;
      const path = decodeURIComponent(String(url).slice(idx + marker.length).split('?')[0]);
      await sb.storage.from(BUCKET).remove([path]);
    } catch (e) {
      /* silencioso */
    }
  }

  function selectedFilesText(inputId) {
    const input = document.getElementById(inputId);
    const list = document.getElementById(inputId + '-list');
    if (!input || !list) return;
    list.innerHTML = Array.from(input.files || [])
      .map((f) => `<p class="truncate">• ${U.escape(f.name)} <span class="text-slate-400">(${Math.round(f.size / 1024)} KB)</span></p>`)
      .join('');
  }

  /* ============ Formulário de OS ============ */
  async function openForm(row) {
    if (RF.auth.isMotorista()) {
      if (row) return openExecution(row);
      RF.ui.toast('Somente administradores ou operadores podem criar ordens de serviço.', 'warning');
      return;
    }

    const isEdit = !!row;
    const o = row || {
      status: 'Solicitada',
      motorista_id: RF.app.getMotoristaId(),
      data_hora: new Date().toISOString(),
      origem: '',
      destino: '',
      passageiro_carga: '',
      observacoes: '',
      km_inicial: 0,
      km_final: 0,
      valor_cliente: 0,
      valor_repasse: 0
    };

    let routes = [];
    let deletedRouteIds = [];
    if (isEdit) {
      try {
        routes = row.rotas ? row.rotas.map((r, i) => ({ ...r, sequencia: i + 1 })) : await loadRotas(o.id);
      } catch (err) {
        RF.ui.toast(U.errorMessage(err), 'warning');
      }
    }

    const initialSolicitante = o.solicitante_tipo && o.solicitante_id
      ? `${o.solicitante_tipo}:${o.solicitante_id}`
      : (o.cliente_id ? `cliente:${o.cliente_id}` : '');

    RF.ui.openModal({
      title: isEdit ? `Editar OS #${o.id}` : 'Nova ordem de serviço',
      subtitle: isEdit ? 'Atualize os dados da ordem' : 'Preencha os dados da solicitação',
      size: 'max-w-4xl',
      content: `
        <form id="os-form" class="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div class="sm:col-span-3">
            <label class="label" for="os-solicitante">Solicitante</label>
            <select id="os-solicitante" class="input" required>
              ${solicitanteOptions(initialSolicitante)}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-tipo">Tipo de serviço</label>
            <select id="os-tipo" class="input" required>
              <option value="">Selecione…</option>
              ${optionList(lookups.tipos, o.tipo_servico_id, (t) => t.nome)}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-motorista">Motorista</label>
            <select id="os-motorista" class="input">
              <option value="">A definir</option>
              ${optionList(lookups.motoristas, o.motorista_id, (m) => `${m.nome}${m.tipo === 'Terceirizado' ? ' (terceirizado)' : ''}`)}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-veiculo">Veículo</label>
            <select id="os-veiculo" class="input">
              <option value="">A definir</option>
              ${optionList(lookups.veiculos, o.veiculo_id, (v) => veiculoLabel(v))}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-status">Status</label>
            <select id="os-status" class="input">
              ${STATUS_OPTIONS.map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-data">Data e hora da solicitação</label>
            <input id="os-data" type="datetime-local" class="input" required value="${U.toDateTimeInput(o.data_hora)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-origem">Origem da OS (opcional se houver rotas)</label>
            <input id="os-origem" class="input" value="${U.escape(o.origem)}" placeholder="Endereço / local de saída" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-destino">Destino da OS (opcional se houver rotas)</label>
            <input id="os-destino" class="input" value="${U.escape(o.destino)}" placeholder="Endereço / local de entrega" />
          </div>
          <div class="sm:col-span-6">
            <label class="label" for="os-passageiro">Passageiro / Carga</label>
            <input id="os-passageiro" class="input" value="${U.escape(o.passageiro_carga || '')}" placeholder="Nome do passageiro ou descrição da carga" />
          </div>
          <div class="sm:col-span-6">
            <label class="label" for="os-obs">Observações</label>
            <textarea id="os-obs" class="input" rows="2">${U.escape(o.observacoes || '')}</textarea>
          </div>

          <div class="sm:col-span-6 mt-1 border-t border-slate-100 pt-4">
            <div class="flex items-start justify-between gap-3">
              <div>
                <h4 class="text-sm font-bold text-slate-800">Rotas</h4>
                <p class="text-xs text-slate-500">Uma OS pode ter uma ou várias rotas. Campos de cliente, empresa, motivo e KM são opcionais.</p>
              </div>
              <button type="button" class="btn-secondary" id="os-add-rota">Adicionar rota</button>
            </div>
            <div id="os-rotas" class="mt-3 space-y-2"></div>
            <div class="mt-3 flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span class="text-xs font-semibold text-slate-600">KM Total (rotas)</span>
              <input id="os-km-total-rotas" type="number" step="0.01" min="0" class="input w-32 text-right" value="0" readonly />
            </div>
          </div>

          <div class="sm:col-span-6 mt-1 border-t border-slate-100 pt-4">
            <h4 class="text-sm font-bold text-slate-800">Execução</h4>
            <p class="text-xs text-slate-500">KM e horários podem ser preenchidos pelo motorista.</p>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-kmi">KM inicial</label>
            <input id="os-kmi" type="number" step="0.01" min="0" class="input" value="${Number(o.km_inicial || 0)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-kmf">KM final</label>
            <input id="os-kmf" type="number" step="0.01" min="0" class="input" value="${Number(o.km_final || 0)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-inicio">Início da execução</label>
            <input id="os-inicio" type="datetime-local" class="input" value="${U.toDateTimeInput(o.data_inicio)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-fim">Fim da execução</label>
            <input id="os-fim" type="datetime-local" class="input" value="${U.toDateTimeInput(o.data_fim)}" />
          </div>

          <div class="sm:col-span-6 mt-1 border-t border-slate-100 pt-4">
            <h4 class="text-sm font-bold text-slate-800">Financeiro</h4>
            <p class="text-xs text-slate-500">Valores visíveis apenas para administradores e operadores.</p>
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-vcli">Valor cobrado do cliente (R$)</label>
            <input id="os-vcli" type="number" step="0.01" min="0" class="input" value="${Number(o.valor_cliente || 0)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="os-vrep">Valor de repasse ao motorista (R$)</label>
            <input id="os-vrep" type="number" step="0.01" min="0" class="input" value="${Number(o.valor_repasse || 0)}" />
          </div>
        </form>`,
      footer: `
        <button type="button" class="btn-secondary" data-modal-close>Cancelar</button>
        <button type="submit" form="os-form" class="btn-primary" data-save>${isEdit ? 'Salvar alterações' : 'Criar ordem de serviço'}</button>`,
      onMount(root, close) {
        const form = root.querySelector('#os-form');

        function updateTotal() {
          const total = routes.reduce((sum, r) => sum + (Number(r.km) || 0), 0);
          root.querySelector('#os-km-total-rotas').value = total.toFixed(2);
        }

        function routeRowsHtml() {
          if (!routes.length) {
            return '<div class="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-500">Nenhuma rota adicionada.</div>';
          }
          return routes
            .map(
              (r, i) => `
              <div class="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <div class="flex items-start justify-between gap-3">
                  <div class="min-w-0">
                    <p class="truncate text-xs font-bold text-slate-700">${U.escape(routeDisplayLabel(r, i))}</p>
                    <p class="truncate text-xs text-slate-500">${U.escape(`${r.cliente_id ? routeEntityLabel(r.cliente_id, lookups.clientes) : '—'} · ${r.empresa_id ? routeEntityLabel(r.empresa_id, lookups.empresas) : '—'}`)}</p>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <span class="rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700">${r.km === null || r.km === undefined || r.km === '' ? '—' : `${Number(r.km).toFixed(2)} km`}</span>
                    <button type="button" class="btn-icon" data-route-edit="${i}" title="Editar rota">
                      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Z"/></svg>
                    </button>
                    <button type="button" class="btn-icon danger" data-route-del="${i}" title="Excluir rota">
                      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/></svg>
                    </button>
                  </div>
                </div>
                ${r.motivo ? `<p class="mt-1 text-xs text-slate-500">Motivo: ${U.escape(r.motivo)}</p>` : ''}
              </div>`
            )
            .join('');
        }

        function renderRoutes() {
          const box = root.querySelector('#os-rotas');
          box.innerHTML = routeRowsHtml();
          box.querySelectorAll('[data-route-edit]').forEach((btn) =>
            btn.addEventListener('click', () => openRouteForm(Number(btn.getAttribute('data-route-edit'))))
          );
          box.querySelectorAll('[data-route-del]').forEach((btn) =>
            btn.addEventListener('click', async () => {
              const index = Number(btn.getAttribute('data-route-del'));
              const confirmed = await RF.ui.confirm({
                title: 'Excluir rota?',
                message: 'A rota será removida desta ordem de serviço.',
                confirmLabel: 'Excluir',
                danger: true
              });
              if (!confirmed) return;
              const removed = routes.splice(index, 1)[0];
              if (removed && removed.id) deletedRouteIds.push(removed.id);
              renderRoutes();
            })
          );
          updateTotal();
        }

        function openRouteForm(index) {
          const isNew = index === null || index === undefined;
          const current = isNew
            ? { cliente_id: null, empresa_id: null, motivo: '', origem: '', destino: '', km: null, origem_lat: null, origem_lng: null, destino_lat: null, destino_lng: null }
            : routes[index];
          const sourceState = {
            origem: { lat: current.origem_lat || null, lng: current.origem_lng || null },
            destino: { lat: current.destino_lat || null, lng: current.destino_lng || null }
          };
          const origemSourceValue = current.origem_source || sourceValueFromText(current.origem);
          const destinoSourceValue = current.destino_source || sourceValueFromText(current.destino);

          RF.ui.openModal({
            title: isNew ? 'Adicionar rota' : 'Editar rota',
            subtitle: isNew ? 'Preencha os dados da rota' : `ROTA ${Number(current.sequencia || index + 1)}`,
            size: 'max-w-3xl',
            content: `
              <form id="rota-form" class="grid grid-cols-1 gap-4 sm:grid-cols-6">
                <div class="sm:col-span-3">
                  <label class="label" for="rt-cliente">Cliente da rota (opcional)</label>
                  <select id="rt-cliente" class="input">${entitySelectOptions(lookups.clientes, current.cliente_id, 'cliente')}</select>
                </div>
                <div class="sm:col-span-3">
                  <label class="label" for="rt-empresa">Empresa da rota (opcional)</label>
                  <select id="rt-empresa" class="input">${entitySelectOptions(lookups.empresas, current.empresa_id, 'empresa')}</select>
                </div>
                <div class="sm:col-span-6">
                  <label class="label" for="rt-motivo">Motivo (opcional)</label>
                  <input id="rt-motivo" class="input" value="${U.escape(current.motivo || '')}" placeholder="Ex.: entrega, coleta, visita" />
                </div>
                <div class="sm:col-span-3">
                  <label class="label" for="rt-origem-source">Origem</label>
                  <select id="rt-origem-source" class="input">${routeSourceOptions(origemSourceValue)}</select>
                  <input id="rt-origem" class="input mt-2" value="${U.escape(current.origem || '')}" placeholder="Endereço de origem" required />
                  <div class="mt-2 grid grid-cols-2 gap-2">
                    <input id="rt-origem-lat" type="number" step="any" class="input" value="${current.origem_lat === null || current.origem_lat === undefined ? '' : Number(current.origem_lat)}" placeholder="Lat (opcional)" />
                    <input id="rt-origem-lng" type="number" step="any" class="input" value="${current.origem_lng === null || current.origem_lng === undefined ? '' : Number(current.origem_lng)}" placeholder="Lng (opcional)" />
                  </div>
                  <button type="button" class="btn-secondary mt-2 w-full" id="rt-origem-mapa">Selecionar no mapa</button>
                </div>
                <div class="sm:col-span-3">
                  <label class="label" for="rt-destino-source">Destino</label>
                  <select id="rt-destino-source" class="input">${routeSourceOptions(destinoSourceValue)}</select>
                  <input id="rt-destino" class="input mt-2" value="${U.escape(current.destino || '')}" placeholder="Endereço de destino" required />
                  <div class="mt-2 grid grid-cols-2 gap-2">
                    <input id="rt-destino-lat" type="number" step="any" class="input" value="${current.destino_lat === null || current.destino_lat === undefined ? '' : Number(current.destino_lat)}" placeholder="Lat (opcional)" />
                    <input id="rt-destino-lng" type="number" step="any" class="input" value="${current.destino_lng === null || current.destino_lng === undefined ? '' : Number(current.destino_lng)}" placeholder="Lng (opcional)" />
                  </div>
                  <button type="button" class="btn-secondary mt-2 w-full" id="rt-destino-mapa">Selecionar no mapa</button>
                </div>
                <div class="sm:col-span-3">
                  <label class="label" for="rt-km">KM da rota (opcional)</label>
                  <input id="rt-km" type="number" step="0.01" min="0" class="input" value="${current.km === null || current.km === undefined ? '' : Number(current.km)}" />
                </div>
                <div class="sm:col-span-3 flex items-end">
                  <button type="button" class="btn-secondary w-full" id="rt-suggest">Sugerir KM</button>
                </div>
                <p class="sm:col-span-6 text-xs text-slate-500">Origem e destino podem vir de motoristas, clientes, empresas ou texto livre. Se a localização automática falhar, informe latitude e longitude manualmente. O KM pode ser ajustado depois.</p>
              </form>`,
            footer: `
              <button type="button" class="btn-secondary" data-modal-close>Cancelar</button>
              <button type="submit" form="rota-form" class="btn-primary">${isNew ? 'Adicionar rota' : 'Salvar rota'}</button>`,
            onMount(routeRoot, closeRoute) {
              const routeForm = routeRoot.querySelector('#rota-form');
              const clienteSel = routeRoot.querySelector('#rt-cliente');
              const empresaSel = routeRoot.querySelector('#rt-empresa');
              const origemInput = routeRoot.querySelector('#rt-origem');
              const destinoInput = routeRoot.querySelector('#rt-destino');
              const origemSourceSel = routeRoot.querySelector('#rt-origem-source');
              const destinoSourceSel = routeRoot.querySelector('#rt-destino-source');

              function coordInput(kind, axis) {
                return routeRoot.querySelector('#rt-' + kind + '-' + axis);
              }

              function validPoint(point) {
                return !!point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) &&
                  point.lat !== null && point.lat !== '' && point.lng !== null && point.lng !== '';
              }

              function readCoords(kind) {
                const lat = coordInput(kind, 'lat').value.trim();
                const lng = coordInput(kind, 'lng').value.trim();
                if (!lat || !lng) return null;
                const point = { lat: Number(lat), lng: Number(lng) };
                return validPoint(point) ? point : null;
              }

              function writeCoords(kind, point) {
                coordInput(kind, 'lat').value = validPoint(point) ? String(point.lat) : '';
                coordInput(kind, 'lng').value = validPoint(point) ? String(point.lng) : '';
                sourceState[kind] = validPoint(point) ? { lat: Number(point.lat), lng: Number(point.lng) } : { lat: null, lng: null };
              }

              clienteSel.addEventListener('change', () => {
                const [prefix, idRaw] = String(clienteSel.value).split(':');
                if (prefix !== 'cliente' || !idRaw || empresaSel.value) return;
                const cliente = (lookups.clientes || []).find((c) => Number(c.id) === Number(idRaw));
                if (cliente && cliente.empresa_id) empresaSel.value = 'empresa:' + cliente.empresa_id;
              });

              function fillFromSource(kind, value) {
                const [prefix, idRaw] = String(value).split(':');
                if (prefix === 'livre' || !idRaw) {
                  writeCoords(kind, null);
                  return;
                }
                const list = prefix === 'motorista' ? lookups.motoristas : prefix === 'cliente' ? lookups.clientes : lookups.empresas;
                const entity = (list || []).find((i) => Number(i.id) === Number(idRaw));
                writeCoords(kind, entity ? { lat: entity.latitude, lng: entity.longitude } : null);
                if (entity && entity.endereco) routeRoot.querySelector('#rt-' + kind).value = entity.endereco;
              }

              routeRoot.querySelector('#rt-origem-source').addEventListener('change', (e) => fillFromSource('origem', e.target.value));
              routeRoot.querySelector('#rt-destino-source').addEventListener('change', (e) => fillFromSource('destino', e.target.value));
              origemInput.addEventListener('input', () => { writeCoords('origem', null); origemSourceSel.value = 'livre'; });
              destinoInput.addEventListener('input', () => { writeCoords('destino', null); destinoSourceSel.value = 'livre'; });
              ['origem', 'destino'].forEach((kind) => {
                ['lat', 'lng'].forEach((axis) => {
                  coordInput(kind, axis).addEventListener('input', () => { sourceState[kind] = readCoords(kind); });
                });
                routeRoot.querySelector('#rt-' + kind + '-mapa').addEventListener('click', () => {
                  const point = readCoords(kind);
                  geo.openMapPicker(routeRoot.querySelector('#rt-' + kind), {
                    latitude: point ? point.lat : null,
                    longitude: point ? point.lng : null
                  }, (saved) => writeCoords(kind, { lat: saved.lat, lng: saved.lng }));
                });
              });

              routeRoot.querySelector('#rt-suggest').addEventListener('click', async () => {
                const btn = routeRoot.querySelector('#rt-suggest');
                const origemText = origemInput.value.trim();
                const destinoText = destinoInput.value.trim();
                if (!origemText || !destinoText) {
                  RF.ui.toast('Preencha origem e destino para sugerir KM.', 'warning');
                  return;
                }
                btn.disabled = true;
                btn.textContent = 'Calculando…';
                RF.ui.loading(true);
                try {
                  let a = readCoords('origem') || sourceState.origem;
                  let b = readCoords('destino') || sourceState.destino;
                  let origemErro = '';
                  let destinoErro = '';
                  if (!validPoint(a)) {
                    try {
                      const found = await geo.geocode(origemText);
                      if (found) {
                        a = found;
                        writeCoords('origem', found);
                      } else {
                        origemErro = 'Não foi possível localizar a origem.';
                      }
                    } catch (err) {
                      origemErro = U.errorMessage(err);
                    }
                  }
                  if (!validPoint(b)) {
                    try {
                      const found = await geo.geocode(destinoText);
                      if (found) {
                        b = found;
                        writeCoords('destino', found);
                      } else {
                        destinoErro = 'Não foi possível localizar o destino.';
                      }
                    } catch (err) {
                      destinoErro = U.errorMessage(err);
                    }
                  }
                  if (!validPoint(a) || !validPoint(b)) {
                    const fallback = validPoint(a)
                      ? 'Não foi possível localizar o destino. Informe lat/lng manualmente.'
                      : 'Não foi possível localizar a origem. Informe lat/lng manualmente.';
                    throw new Error([origemErro, destinoErro].filter(Boolean).join(' ') || fallback);
                  }
                  routeRoot.querySelector('#rt-km').value = await geo.routeDistanceKm(a, b);
                } catch (err) {
                  RF.ui.toast(U.errorMessage(err), 'warning');
                } finally {
                  RF.ui.loading(false);
                  btn.disabled = false;
                  btn.textContent = 'Sugerir KM';
                }
              });

              routeForm.addEventListener('submit', (event) => {
                event.preventDefault();
                if (!routeForm.reportValidity()) return;
                const kmValue = routeRoot.querySelector('#rt-km').value.trim();
                const origemPoint = readCoords('origem') || sourceState.origem || {};
                const destinoPoint = readCoords('destino') || sourceState.destino || {};
                const saved = {
                  ...current,
                  cliente_id: String(clienteSel.value).startsWith('cliente:') ? Number(String(clienteSel.value).split(':')[1]) : null,
                  empresa_id: String(empresaSel.value).startsWith('empresa:') ? Number(String(empresaSel.value).split(':')[1]) : null,
                  motivo: routeRoot.querySelector('#rt-motivo').value.trim() || null,
                  origem: origemInput.value.trim(),
                  destino: destinoInput.value.trim(),
                  origem_source: origemSourceSel.value,
                  destino_source: destinoSourceSel.value,
                  km: kmValue === '' ? null : Number(kmValue),
                  origem_lat: origemPoint.lat || null,
                  origem_lng: origemPoint.lng || null,
                  destino_lat: destinoPoint.lat || null,
                  destino_lng: destinoPoint.lng || null,
                  sequencia: isNew ? routes.length + 1 : current.sequencia
                };
                if (isNew) routes.push(saved);
                else routes[index] = saved;
                closeRoute();
                renderRoutes();
              });
            }
          });
        }

        renderRoutes();
        root.querySelector('#os-add-rota').addEventListener('click', () => openRouteForm(null));

        async function persistRoutes(osId) {
          if (deletedRouteIds.length) {
            const { error } = await sb.from('ordem_servico_rotas').delete().in('id', deletedRouteIds);
            if (error) throw error;
          }
          for (let i = 0; i < routes.length; i++) {
            const r = routes[i];
            const row = {
              ordem_servico_id: osId,
              sequencia: i + 1,
              cliente_id: r.cliente_id || null,
              empresa_id: r.empresa_id || null,
              motivo: r.motivo || null,
              origem: r.origem,
              destino: r.destino,
              km: r.km === null || r.km === undefined || r.km === '' ? null : Number(r.km),
              origem_lat: r.origem_lat || null,
              origem_lng: r.origem_lng || null,
              destino_lat: r.destino_lat || null,
              destino_lng: r.destino_lng || null
            };
            const result = r.id
              ? await sb.from('ordem_servico_rotas').update(row).eq('id', r.id)
              : await sb.from('ordem_servico_rotas').insert(row);
            if (result.error) throw result.error;
          }
        }

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (!form.reportValidity()) return;
          const kmInicial = U.toNumber(root.querySelector('#os-kmi').value);
          const kmFinal = U.toNumber(root.querySelector('#os-kmf').value);
          if (kmFinal < kmInicial) {
            RF.ui.toast('O KM final não pode ser menor que o KM inicial.', 'error');
            return;
          }
          const [solicitanteTipo, solicitanteIdRaw] = String(root.querySelector('#os-solicitante').value).split(':');
          const solicitanteId = Number(solicitanteIdRaw) || null;
          if (!solicitanteTipo || !solicitanteId) {
            RF.ui.toast('Selecione um solicitante.', 'warning');
            return;
          }
          const origemText = root.querySelector('#os-origem').value.trim();
          const destinoText = root.querySelector('#os-destino').value.trim();
          const totalKm = routes.reduce((sum, r) => sum + (Number(r.km) || 0), 0);
          const saveBtn = root.querySelector('[data-save]');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando…';
          RF.ui.loading(true);

          const payload = {
            cliente_id: solicitanteTipo === 'cliente' ? solicitanteId : null,
            solicitante_tipo: solicitanteTipo,
            solicitante_id: solicitanteId,
            solicitante_empresa_id: solicitanteTipo === 'empresa' ? solicitanteId : null,
            km_total_rotas: totalKm,
            tipo_servico_id: Number(root.querySelector('#os-tipo').value),
            motorista_id: root.querySelector('#os-motorista').value ? Number(root.querySelector('#os-motorista').value) : null,
            veiculo_id: root.querySelector('#os-veiculo').value ? Number(root.querySelector('#os-veiculo').value) : null,
            status: root.querySelector('#os-status').value,
            data_hora: new Date(root.querySelector('#os-data').value).toISOString(),
            origem: origemText || (routes[0] ? routes[0].origem : 'Não informado'),
            destino: destinoText || (routes.length ? routes[routes.length - 1].destino : 'Não informado'),
            passageiro_carga: root.querySelector('#os-passageiro').value.trim() || null,
            observacoes: root.querySelector('#os-obs').value.trim() || null,
            km_inicial: kmInicial,
            km_final: kmFinal,
            data_inicio: root.querySelector('#os-inicio').value ? new Date(root.querySelector('#os-inicio').value).toISOString() : null,
            data_fim: root.querySelector('#os-fim').value ? new Date(root.querySelector('#os-fim').value).toISOString() : null,
            valor_cliente: U.toNumber(root.querySelector('#os-vcli').value),
            valor_repasse: U.toNumber(root.querySelector('#os-vrep').value)
          };

          let osId = o.id;
          try {
            if (isEdit) {
              const { error } = await sb.from('ordens_servico').update(payload).eq('id', osId);
              if (error) throw error;
            } else {
              const { data, error } = await sb.from('ordens_servico').insert(payload).select('id').single();
              if (error) throw error;
              osId = data.id;
            }
            try {
              await persistRoutes(osId);
            } catch (err) {
              RF.ui.toast('OS salva, mas algumas rotas não foram sincronizadas: ' + U.errorMessage(err), 'warning');
            }
            close();
            RF.ui.toast(isEdit ? 'Ordem de serviço atualizada.' : 'Ordem de serviço criada.');
            await refreshList();
            if (isEdit) openDetail(osId);
          } catch (err) {
            RF.ui.toast(U.errorMessage(err), 'error');
          } finally {
            RF.ui.loading(false);
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Salvar alterações' : 'Criar ordem de serviço';
          }
        });
      }
    });
  }

  /* ============ Registro de execução (todos os perfis) ============ */
  function openExecution(row) {
    const o = row;
    RF.ui.openModal({
      title: `Execução da OS #${o.id}`,
      subtitle: 'Apontamento de KM, horários e status',
      size: 'max-w-2xl',
      content: `
        <form id="exec-form" class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label class="label" for="ex-status">Status</label>
            <select id="ex-status" class="input">
              ${STATUS_OPTIONS.map((s) => `<option value="${s}" ${o.status === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="label" for="ex-kmi">KM inicial</label>
            <input id="ex-kmi" type="number" step="0.01" min="0" class="input" value="${Number(o.km_inicial || 0)}" />
          </div>
          <div>
            <label class="label" for="ex-kmf">KM final</label>
            <input id="ex-kmf" type="number" step="0.01" min="0" class="input" value="${Number(o.km_final || 0)}" />
          </div>
          <div>
            <label class="label" for="ex-inicio">Início</label>
            <input id="ex-inicio" type="datetime-local" class="input" value="${U.toDateTimeInput(o.data_inicio)}" />
          </div>
          <div>
            <label class="label" for="ex-fim">Fim</label>
            <input id="ex-fim" type="datetime-local" class="input" value="${U.toDateTimeInput(o.data_fim)}" />
          </div>
          <div class="sm:col-span-2">
            <label class="label" for="ex-obs">Observações</label>
            <textarea id="ex-obs" class="input" rows="3">${U.escape(o.observacoes || '')}</textarea>
          </div>
          <p class="sm:col-span-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
            KM odômetro calculado automaticamente: <strong>${U.number(Math.max(0, Number(o.km_final || 0) - Number(o.km_inicial || 0)), 2)}</strong> km (atual).
          </p>
        </form>`,
      footer: `
        <button type="button" class="btn-secondary" data-modal-close>Cancelar</button>
        <button type="submit" form="exec-form" class="btn-primary" data-save>Salvar execução</button>`,
      onMount(root, close) {
        const form = root.querySelector('#exec-form');
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          const kmInicial = U.toNumber(root.querySelector('#ex-kmi').value);
          const kmFinal = U.toNumber(root.querySelector('#ex-kmf').value);
          if (kmFinal < kmInicial) {
            RF.ui.toast('O KM final não pode ser menor que o KM inicial.', 'error');
            return;
          }
          const saveBtn = root.querySelector('[data-save]');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando…';
          RF.ui.loading(true);

          const payload = {
            status: root.querySelector('#ex-status').value,
            km_inicial: kmInicial,
            km_final: kmFinal,
            data_inicio: root.querySelector('#ex-inicio').value ? new Date(root.querySelector('#ex-inicio').value).toISOString() : null,
            data_fim: root.querySelector('#ex-fim').value ? new Date(root.querySelector('#ex-fim').value).toISOString() : null,
            observacoes: root.querySelector('#ex-obs').value.trim() || null
          };

          try {
            const { error } = await sb.from('ordens_servico').update(payload).eq('id', o.id);
            if (error) throw error;
            close();
            RF.ui.toast('Execução atualizada.');
            openDetail(o.id);
          } catch (err) {
            RF.ui.toast(U.errorMessage(err), 'error');
          } finally {
            RF.ui.loading(false);
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar execução';
          }
        });
      }
    });
  }

  /* ============ Detalhes da OS ============ */
  function fileCard(url, name, kind, id) {
    const label = U.fileLabel(url, name);
    const isImg = U.isImage(url);
    const deleteAttr = kind === 'anexo' ? `data-del-anexo="${id}"` : `data-del-comprovante="${id}"`;
    return `
      <div class="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
        <a href="${U.escape(url)}" target="_blank" rel="noopener" class="block">
          ${isImg
            ? `<div class="thumb"><img src="${U.escape(url)}" alt="${U.escape(label)}" loading="lazy" /></div>`
            : `<div class="flex aspect-square flex-col items-center justify-center gap-1 p-2 text-center text-slate-500">
                 <svg class="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z"/></svg>
                 <span class="line-clamp-2 text-[10px]">${U.escape(label)}</span>
               </div>`}
        </a>
        <button type="button" ${deleteAttr} class="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-md bg-white/90 text-slate-500 shadow-sm opacity-0 transition hover:text-rose-600 group-hover:opacity-100" title="Remover">
          <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12"/></svg>
        </button>
      </div>`;
  }

  function detailContent(o) {
    const canSeeFinance = RF.auth.canSeeFinance();
    const canManage = RF.auth.canManage();
    const totals = financeTotals(o);
    const anexos = o.anexos_ordem_servico || [];
    const gastos = o.gastos_servico || [];
    const rotas = o.rotas || [];
    const solicitante = solicitanteEntity(o);

    const anexosHtml = anexos.length
      ? `<div class="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">${anexos.map((a) => fileCard(a.url_arquivo, a.nome_arquivo, 'anexo', a.id)).join('')}</div>`
      : '<p class="text-sm text-slate-500">Nenhum anexo enviado.</p>';

    const gastosHtml = gastos.length
      ? `<div class="space-y-2">
          ${gastos
            .map(
              (g) => `
              <div class="rounded-lg border border-slate-200 p-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    <span class="badge badge-slate">${U.escape(g.categoria)}</span>
                    <span class="text-sm font-bold text-slate-800">${U.currency(g.valor)}</span>
                  </div>
                  <div class="flex items-center gap-1">
                    <span class="text-xs text-slate-400">${U.date(g.data_gasto ? g.data_gasto + 'T00:00:00' : g.criado_em)}</span>
                    <button type="button" class="btn-icon danger" data-del-gasto="${g.id}" title="Excluir gasto">
                      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/></svg>
                    </button>
                  </div>
                </div>
                ${g.observacao ? `<p class="mt-1 text-xs text-slate-500">${U.escape(g.observacao)}</p>` : ''}
                ${g.comprovantes_gasto && g.comprovantes_gasto.length
                  ? `<div class="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-6">${g.comprovantes_gasto.map((c) => fileCard(c.url_arquivo, c.nome_arquivo, 'comprovante', c.id)).join('')}</div>`
                  : ''}
              </div>`
            )
            .join('')}
        </div>`
      : '<p class="text-sm text-slate-500">Nenhum gasto lançado.</p>';

    const rotasHtml = rotas.length
      ? `<div class="space-y-2">
          ${rotas
            .map(
              (r, i) => `
              <div class="rounded-lg border border-slate-200 bg-white p-3">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <span class="min-w-0 truncate text-xs font-bold text-slate-700">${U.escape(routeDisplayLabel(r, i))}</span>
                  <span class="rounded bg-slate-100 px-2 py-1 font-mono text-xs text-slate-700">${r.km === null || r.km === undefined || r.km === '' ? '—' : `${Number(r.km).toFixed(2)} km`}</span>
                </div>
                <p class="mt-1 text-xs text-slate-500">${U.escape(`${r.cliente_id ? routeEntityLabel(r.cliente_id, lookups.clientes) : '—'} · ${r.empresa_id ? routeEntityLabel(r.empresa_id, lookups.empresas) : '—'}`)}</p>
                ${r.motivo ? `<p class="mt-1 text-xs text-slate-500">Motivo: ${U.escape(r.motivo)}</p>` : ''}
              </div>`
            )
            .join('')}
        </div>`
      : '<p class="text-sm text-slate-500">Nenhuma rota cadastrada nesta ordem de serviço.</p>';

    return `
      <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2">
            ${U.statusBadge(o.status)}
            <span class="text-xs text-slate-500">${U.dateTime(o.data_hora)}</span>
          </div>
          <span class="text-sm font-semibold text-slate-600">${U.escape(o.tipos_servico ? o.tipos_servico.nome : '—')}</span>
        </div>

        <dl class="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-2 lg:grid-cols-3">
          ${RF.ui.infoRow('Solicitante', U.escape(solicitanteLabel(o)))}
          ${RF.ui.infoRow('Tipo de solicitante', solicitanteTipo(o) === 'empresa' ? 'Empresa' : solicitanteTipo(o) === 'cliente' ? 'Cliente' : '—')}
          ${RF.ui.infoRow('Documento', U.escape(solicitante ? solicitante.cnpj_cpf : '—'))}
          ${RF.ui.infoRow('WhatsApp', U.escape(solicitante ? solicitante.contato_whatsapp : '—'))}
          ${RF.ui.infoRow('Motorista', U.escape(o.motoristas ? o.motoristas.nome : 'A definir'))}
          ${RF.ui.infoRow('Veículo', U.escape(veiculoLabel(o.veiculos)))}
          ${RF.ui.infoRow('Passageiro / Carga', U.escape(o.passageiro_carga || '—'))}
          <div class="sm:col-span-2 lg:col-span-3">
            <dt class="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Rotas</dt>
            <dd class="mt-2 space-y-2 text-sm text-slate-800">${rotasHtml}</dd>
          </div>
          <div class="sm:col-span-2 lg:col-span-3">
            <dt class="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Observações</dt>
            <dd class="mt-0.5 whitespace-pre-line text-sm text-slate-700">${U.escape(o.observacoes || '—')}</dd>
          </div>
        </dl>

        <div class="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div class="rounded-lg border border-slate-200 p-3">
            <p class="text-[10px] font-bold uppercase tracking-wide text-slate-400">KM inicial</p>
            <p class="mt-1 text-lg font-bold text-slate-800">${U.number(o.km_inicial, 2)}</p>
          </div>
          <div class="rounded-lg border border-slate-200 p-3">
            <p class="text-[10px] font-bold uppercase tracking-wide text-slate-400">KM final</p>
            <p class="mt-1 text-lg font-bold text-slate-800">${U.number(o.km_final, 2)}</p>
          </div>
          <div class="rounded-lg border border-slate-200 p-3">
            <p class="text-[10px] font-bold uppercase tracking-wide text-slate-400">KM odômetro</p>
            <p class="mt-1 text-lg font-bold text-slate-800">${U.number(o.km_total, 2)}</p>
          </div>
          <div class="rounded-lg border border-brand-200 bg-brand-50/60 p-3">
            <p class="text-[10px] font-bold uppercase tracking-wide text-brand-700">KM total (rotas)</p>
            <p class="mt-1 text-lg font-bold text-brand-700">${U.number(o.km_total_rotas !== undefined && o.km_total_rotas !== null ? o.km_total_rotas : U.sum(rotas, (r) => r.km), 2)}</p>
          </div>
          <div class="rounded-lg border border-slate-200 p-3">
            <p class="text-[10px] font-bold uppercase tracking-wide text-slate-400">Duração</p>
            <p class="mt-1 text-sm font-bold text-slate-800">${U.time(o.data_inicio)} → ${U.time(o.data_fim)}</p>
            <p class="text-[11px] text-slate-400">${U.date(o.data_inicio)}</p>
          </div>
        </div>

        ${canSeeFinance ? `
          <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div class="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
              <p class="text-[10px] font-bold uppercase tracking-wide text-emerald-700">Valor cliente</p>
              <p class="mt-1 text-lg font-bold text-emerald-800">${U.currency(totals.cliente)}</p>
            </div>
            <div class="rounded-lg border border-blue-200 bg-blue-50/60 p-3">
              <p class="text-[10px] font-bold uppercase tracking-wide text-blue-700">Repasse</p>
              <p class="mt-1 text-lg font-bold text-blue-800">${U.currency(totals.repasse)}</p>
            </div>
            <div class="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
              <p class="text-[10px] font-bold uppercase tracking-wide text-amber-700">Gastos</p>
              <p class="mt-1 text-lg font-bold text-amber-800">${U.currency(totals.gastos)}</p>
            </div>
            <div class="rounded-lg border ${totals.lucro >= 0 ? 'border-emerald-200 bg-emerald-50/60' : 'border-rose-200 bg-rose-50/60'} p-3">
              <p class="text-[10px] font-bold uppercase tracking-wide ${totals.lucro >= 0 ? 'text-emerald-700' : 'text-rose-700'}">Lucro líquido</p>
              <p class="mt-1 text-lg font-bold ${totals.lucro >= 0 ? 'text-emerald-800' : 'text-rose-800'}">${U.currency(totals.lucro)}</p>
            </div>
          </div>` : ''}

        <section>
          <div class="mb-2 flex items-center justify-between">
            <h4 class="text-sm font-bold text-slate-800">Anexos e comprovantes da OS</h4>
            <span class="text-xs text-slate-400">${anexos.length} arquivo(s)</span>
          </div>
          ${anexosHtml}
          <div class="mt-3">
            ${RF.ui.uploadBox('os-anexos', 'Enviar fotos/canhotos')}
          </div>
        </section>

        <section>
          <div class="mb-2 flex items-center justify-between">
            <h4 class="text-sm font-bold text-slate-800">Prestação de contas</h4>
            <button type="button" class="btn-secondary" data-add-gasto>
              <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15"/></svg>
              Lançar gasto
            </button>
          </div>
          ${gastosHtml}
        </section>
      </div>`;
  }

  async function openDetail(id) {
    RF.ui.loading(true);
    const [osResult, rotasResult] = await Promise.all([
      sb.from('ordens_servico').select(SELECT).eq('id', id).maybeSingle(),
      sb.from('ordem_servico_rotas').select('*').eq('ordem_servico_id', id).order('sequencia', { ascending: true })
    ]);
    RF.ui.loading(false);
    if (osResult.error) {
      RF.ui.toast(U.errorMessage(osResult.error), 'error');
      return;
    }
    if (rotasResult.error) {
      RF.ui.toast(U.errorMessage(rotasResult.error), 'warning');
    }
    const data = osResult.data;
    if (!data) {
      RF.ui.toast('Ordem de serviço não encontrada.', 'warning');
      return;
    }
    data.rotas = rotasResult.data || [];

    if (RF.auth.isMotorista()) {
      const motoristaId = RF.app.getMotoristaId();
      if (!motoristaId || data.motorista_id !== motoristaId) {
        RF.ui.toast('Você não tem acesso a esta ordem de serviço.', 'error');
        return;
      }
    }

    const canManage = RF.auth.canManage();
    RF.ui.closeAllModals();

    RF.ui.openModal({
      title: `Ordem de serviço #${data.id}`,
      subtitle: solicitanteLabel(data),
      size: 'max-w-5xl',
      content: detailContent(data),
      footer: `
        <button type="button" class="btn-ghost" data-modal-close>Fechar</button>
        <button type="button" class="btn-secondary" data-exec>Registrar execução</button>
        <button type="button" class="btn-primary" data-edit-os>Editar OS</button>
        ${canManage ? `<button type="button" class="btn-danger" data-del-os>Excluir</button>` : ''}`,
      onMount(root, close) {
        const input = root.querySelector('#os-anexos');
        if (input) {
          input.addEventListener('change', async () => {
            selectedFilesText('os-anexos');
            const files = Array.from(input.files || []);
            if (!files.length) return;
            RF.ui.loading(true);
            try {
              const uploaded = await uploadFiles(files, `ordens/${data.id}`);
              const rows = uploaded.map((u) => ({
                ordem_servico_id: data.id,
                url_arquivo: u.url,
                nome_arquivo: u.nome_arquivo
              }));
              if (rows.length) {
                const { error: insErr } = await sb.from('anexos_ordem_servico').insert(rows);
                if (insErr) throw insErr;
              }
              RF.ui.toast('Anexo(s) enviado(s).');
              openDetail(data.id);
            } catch (err) {
              RF.ui.toast(U.errorMessage(err), 'error');
            } finally {
              RF.ui.loading(false);
            }
          });
        }

        root.querySelectorAll('[data-del-anexo]').forEach((btn) =>
          btn.addEventListener('click', async () => {
            const anexoId = Number(btn.getAttribute('data-del-anexo'));
            const anexo = (data.anexos_ordem_servico || []).find((a) => a.id === anexoId);
            const ok = await RF.ui.confirm({
              title: 'Remover anexo',
              message: 'Deseja remover este anexo?',
              confirmLabel: 'Remover',
              danger: true
            });
            if (!ok) return;
            RF.ui.loading(true);
            const { error: delErr } = await sb.from('anexos_ordem_servico').delete().eq('id', anexoId);
            if (!delErr && anexo) await removeStorageFile(anexo.url_arquivo);
            RF.ui.loading(false);
            if (delErr) {
              RF.ui.toast(U.errorMessage(delErr), 'error');
              return;
            }
            RF.ui.toast('Anexo removido.');
            openDetail(data.id);
          })
        );

        root.querySelectorAll('[data-del-comprovante]').forEach((btn) =>
          btn.addEventListener('click', async () => {
            const compId = Number(btn.getAttribute('data-del-comprovante'));
            let comp = null;
            (data.gastos_servico || []).forEach((g) => {
              (g.comprovantes_gasto || []).forEach((c) => {
                if (c.id === compId) comp = c;
              });
            });
            const ok = await RF.ui.confirm({
              title: 'Remover comprovante',
              message: 'Deseja remover este comprovante?',
              confirmLabel: 'Remover',
              danger: true
            });
            if (!ok) return;
            RF.ui.loading(true);
            const { error: delErr } = await sb.from('comprovantes_gasto').delete().eq('id', compId);
            if (!delErr && comp) await removeStorageFile(comp.url_arquivo);
            RF.ui.loading(false);
            if (delErr) {
              RF.ui.toast(U.errorMessage(delErr), 'error');
              return;
            }
            RF.ui.toast('Comprovante removido.');
            openDetail(data.id);
          })
        );

        root.querySelectorAll('[data-del-gasto]').forEach((btn) =>
          btn.addEventListener('click', async () => {
            const gastoId = Number(btn.getAttribute('data-del-gasto'));
            const gasto = (data.gastos_servico || []).find((g) => g.id === gastoId);
            const ok = await RF.ui.confirm({
              title: 'Excluir gasto',
              message: 'Deseja excluir este gasto e seus comprovantes?',
              confirmLabel: 'Excluir',
              danger: true
            });
            if (!ok) return;
            RF.ui.loading(true);
            const { error: delErr } = await sb.from('gastos_servico').delete().eq('id', gastoId);
            if (!delErr && gasto) {
              for (const c of gasto.comprovantes_gasto || []) {
                await removeStorageFile(c.url_arquivo);
              }
            }
            RF.ui.loading(false);
            if (delErr) {
              RF.ui.toast(U.errorMessage(delErr), 'error');
              return;
            }
            RF.ui.toast('Gasto excluído.');
            openDetail(data.id);
          })
        );

        root.querySelector('[data-add-gasto]').addEventListener('click', () => openGastoForm(data));
        root.querySelector('[data-exec]').addEventListener('click', () => openExecution(data));
        root.querySelector('[data-edit-os]').addEventListener('click', () => openForm(data));
        const delBtn = root.querySelector('[data-del-os]');
        if (delBtn) delBtn.addEventListener('click', () => remove(data));
      }
    });
  }

  /* ============ Gasto ============ */
  async function openGastoForm(order, gasto, onSaved) {
    const currentOrder = order || null;
    const currentGasto = gasto || null;
    const isEdit = !!currentGasto;
    const selectedOsId = currentGasto ? currentGasto.ordem_servico_id : currentOrder ? currentOrder.id : null;
    const comprovantesAtuais = currentGasto ? currentGasto.comprovantes_gasto || [] : [];
    const gastoData = currentGasto ? currentGasto.data_gasto || currentGasto.criado_em : new Date();
    const dataValue = U.toDateInput(String(gastoData || '').length === 10 ? gastoData + 'T00:00:00' : gastoData);

    RF.ui.loading(true);
    let query = sb
      .from('ordens_servico')
      .select('id, data_hora, status, cliente_id, solicitante_tipo, solicitante_id, clientes (razao_social_nome), empresas (razao_social_nome), motoristas (nome)')
      .order('data_hora', { ascending: false })
      .limit(200);

    if (RF.auth.isMotorista()) {
      const motoristaId = RF.app.getMotoristaId();
      if (motoristaId) query = query.eq('motorista_id', motoristaId);
    }

    const { data, error } = await query;
    RF.ui.loading(false);

    if (error) RF.ui.toast(U.errorMessage(error), 'warning');

    const orders = data || [];
    if (currentOrder && !orders.some((o) => o.id === currentOrder.id)) {
      orders.unshift(currentOrder);
    }
    const osOptions = orders
      .map(
        (o) =>
          `<option value="${o.id}"${selectedOsId && String(o.id) === String(selectedOsId) ? ' selected' : ''}>#${o.id} — ${U.escape(solicitanteLabel(o) === '—' ? 'Sem solicitante' : solicitanteLabel(o))} — ${U.date(o.data_hora)} (${U.escape(o.status)})</option>`
      )
      .join('');

    RF.ui.openModal({
      title: isEdit ? 'Editar gasto' : currentOrder ? `Lançar gasto — OS #${currentOrder.id}` : 'Lançar gasto',
      subtitle: isEdit
        ? 'Ajuste os dados do lançamento'
        : currentOrder
          ? 'Despesas entram no cálculo do lucro líquido'
          : 'O vínculo com uma ordem de serviço é opcional',
      size: 'max-w-xl',
      content: `
        <form id="gasto-form" class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label class="label" for="gs-os">Ordem de serviço <span class="font-normal text-slate-400">(opcional)</span></label>
            <select id="gs-os" class="input">
              <option value="">Sem vínculo com OS</option>
              ${osOptions}
            </select>
          </div>
          <div>
            <label class="label" for="gs-data">Data do gasto</label>
            <input id="gs-data" type="date" class="input" required value="${dataValue}" />
          </div>
          <div>
            <label class="label" for="gs-val">Valor (R$)</label>
            <input id="gs-val" type="number" step="0.01" min="0.01" class="input" required placeholder="0,00" value="${isEdit ? Number(currentGasto.valor || 0) : ''}" />
          </div>
          <div class="sm:col-span-2">
            <label class="label" for="gs-cat">Categoria</label>
            <select id="gs-cat" class="input" required>
              ${CATEGORIAS.map((c) => `<option value="${c}"${isEdit && currentGasto.categoria === c ? ' selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="sm:col-span-2">
            <label class="label" for="gs-obs">Observação</label>
            <input id="gs-obs" class="input" maxlength="255" placeholder="Ex.: abastecimento no posto X" value="${U.escape(isEdit ? currentGasto.observacao || '' : '')}" />
          </div>
          <div class="sm:col-span-2">
            <label class="label">Comprovantes</label>
            ${comprovantesAtuais.length
              ? `<div class="mb-2 flex flex-wrap gap-2">
                  ${comprovantesAtuais
                    .map((c) => {
                      const url = U.escape(c.url_arquivo);
                      const label = U.escape(U.fileLabel(c.url_arquivo, c.nome_arquivo));
                      return `<a href="${url}" target="_blank" rel="noopener" class="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100">${label}</a>`;
                    })
                    .join('')}
                </div>
                <p class="mb-2 text-[11px] text-slate-400">Os comprovantes atuais serão mantidos.</p>`
              : ''}
            ${RF.ui.uploadBox('gasto-files', isEdit ? 'Anexar novos recibos' : 'Anexar recibos')}
          </div>
        </form>`,
      footer: `
        <button type="button" class="btn-secondary" data-modal-close>Cancelar</button>
        <button type="submit" form="gasto-form" class="btn-primary" data-save>${isEdit ? 'Salvar alterações' : 'Salvar gasto'}</button>`,
      onMount(root, close) {
        const input = root.querySelector('#gasto-files');
        input.addEventListener('change', () => selectedFilesText('gasto-files'));

        const form = root.querySelector('#gasto-form');
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (!form.reportValidity()) return;
          const saveBtn = root.querySelector('[data-save]');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando…';
          RF.ui.loading(true);

          try {
            const osValue = root.querySelector('#gs-os').value;
            const savedOsId = osValue ? Number(osValue) : null;
            const payload = {
              ordem_servico_id: savedOsId,
              data_gasto: root.querySelector('#gs-data').value,
              categoria: root.querySelector('#gs-cat').value,
              valor: U.toNumber(root.querySelector('#gs-val').value),
              observacao: root.querySelector('#gs-obs').value.trim() || null
            };
            let gastoId = currentGasto ? currentGasto.id : null;
            if (isEdit) {
              const { error } = await sb.from('gastos_servico').update(payload).eq('id', gastoId);
              if (error) throw error;
            } else {
              const { data: gasto, error } = await sb.from('gastos_servico').insert(payload).select().single();
              if (error) throw error;
              gastoId = gasto.id;
            }

            const files = Array.from(input.files || []);
            if (files.length) {
              const uploaded = await uploadFiles(files, `gastos/${gastoId}`);
              const rows = uploaded.map((u) => ({
                gasto_servico_id: gastoId,
                url_arquivo: u.url,
                nome_arquivo: u.nome_arquivo
              }));
              const { error: compErr } = await sb.from('comprovantes_gasto').insert(rows);
              if (compErr) throw compErr;
            }

            RF.ui.toast(isEdit ? 'Gasto atualizado.' : 'Gasto lançado.');
            if (typeof onSaved === 'function') {
              close();
              await onSaved();
            } else if (currentOrder && savedOsId === currentOrder.id) {
              openDetail(currentOrder.id);
            } else {
              close();
              RF.app.refresh();
            }
          } catch (err) {
            RF.ui.toast(U.errorMessage(err), 'error');
          } finally {
            RF.ui.loading(false);
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Salvar alterações' : 'Salvar gasto';
          }
        });
      }
    });
  }

  async function remove(row) {
    const ok = await RF.ui.confirm({
      title: 'Excluir ordem de serviço',
      message: `Deseja excluir a OS #${row.id}? Anexos, gastos e comprovantes vinculados também serão removidos.`,
      confirmLabel: 'Excluir',
      danger: true
    });
    if (!ok) return;
    RF.ui.loading(true);
    try {
      const files = [];
      (row.anexos_ordem_servico || []).forEach((a) => files.push(a.url_arquivo));
      (row.gastos_servico || []).forEach((g) => (g.comprovantes_gasto || []).forEach((c) => files.push(c.url_arquivo)));
      const { error } = await sb.from('ordens_servico').delete().eq('id', row.id);
      if (error) throw error;
      for (const url of files) await removeStorageFile(url);
      RF.ui.closeAllModals();
      RF.ui.toast('Ordem de serviço excluída.');
      await refreshList();
    } catch (err) {
      RF.ui.toast(U.errorMessage(err), 'error');
    } finally {
      RF.ui.loading(false);
    }
  }

  /* ============ Página ============ */
  RF.pages.ordens = {
    async render(container) {
      containerRef = container;
      filters = { search: '', status: '', motorista: '', cliente: '', start: '', end: '' };
      const isMotorista = RF.auth.isMotorista();
      const canManage = RF.auth.canManage();

      await loadLookups();

      container.innerHTML = `
        ${RF.ui.pageHeader({
          title: isMotorista ? 'Minhas ordens de serviço' : 'Ordens de Serviço',
          subtitle: isMotorista ? 'Serviços atribuídos a você' : 'Solicitações, execução e prestação de contas',
          actions: canManage ? `<button type="button" class="btn-primary" data-new>
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15"/></svg>
            Nova OS
          </button>` : ''
        })}

        <div class="card mb-4">
          <div class="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
            <div class="relative lg:col-span-2">
              <svg class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"/></svg>
              <input id="os-search" class="input pl-9" placeholder="Buscar por rota, carga ou nº da OS" />
            </div>
            <select id="os-fstatus" class="input">
              <option value="">Todos os status</option>
              ${STATUS_OPTIONS.map((s) => `<option value="${s}">${s}</option>`).join('')}
            </select>
            ${isMotorista ? '' : `
              <select id="os-fmotorista" class="input">
                <option value="">Todos os motoristas</option>
                ${optionList(lookups.motoristas, '', (m) => m.nome)}
              </select>
              <select id="os-fcliente" class="input">
                ${solicitanteOptions(filters.cliente, 'Todos os solicitantes')}
              </select>`}
            <div class="${isMotorista ? 'lg:col-span-2' : 'lg:col-span-1'} grid grid-cols-2 gap-2">
              <input id="os-fstart" type="date" class="input" title="Data inicial" />
              <input id="os-fend" type="date" class="input" title="Data final" />
            </div>
          </div>
          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-4 py-2.5">
            <p id="ordens-count" class="text-xs font-medium text-slate-500"></p>
            <button type="button" class="text-xs font-semibold text-slate-500 hover:text-slate-800" data-clear>Limpar filtros</button>
          </div>
        </div>

        <div class="card">
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr>
                <th>OS</th><th>Data</th><th>Solicitante</th><th>Rota</th><th>Motorista</th>
                <th class="hidden lg:table-cell">Veículo</th><th>Status</th>
                <th>KM total</th><th></th>
              </tr></thead>
              <tbody id="ordens-tbody"></tbody>
            </table>
          </div>
        </div>`;

      const searchInput = container.querySelector('#os-search');
      searchInput.addEventListener('input', U.debounce(() => {
        filters.search = searchInput.value;
        load();
      }, 250));

      const statusSelect = container.querySelector('#os-fstatus');
      statusSelect.addEventListener('change', () => {
        filters.status = statusSelect.value;
        load();
      });

      const mSel = container.querySelector('#os-fmotorista');
      if (mSel) mSel.addEventListener('change', () => { filters.motorista = mSel.value; load(); });

      const cSel = container.querySelector('#os-fcliente');
      if (cSel) cSel.addEventListener('change', () => { filters.cliente = cSel.value; load(); });

      const startInput = container.querySelector('#os-fstart');
      const endInput = container.querySelector('#os-fend');
      startInput.addEventListener('change', () => { filters.start = startInput.value; load(); });
      endInput.addEventListener('change', () => { filters.end = endInput.value; load(); });

      container.querySelector('[data-clear]').addEventListener('click', () => {
        filters = { search: '', status: '', motorista: '', cliente: '', start: '', end: '' };
        searchInput.value = '';
        statusSelect.value = '';
        if (mSel) mSel.value = '';
        if (cSel) cSel.value = '';
        startInput.value = '';
        endInput.value = '';
        load();
      });

      container.querySelectorAll('[data-new]').forEach((btn) => btn.addEventListener('click', () => openForm()));

      await load();
    },
    openForm,
    openDetail,
    openGastoForm
  };
})();
