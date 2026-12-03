/* RotasFlow — cadastro de clientes */
(function () {
  const U = RF.utils;
  const sb = RF.supabase;
  const geo = RF.geo;
  let search = '';
  let companies = [];

  function tipoBadge(tipo) {
    return tipo === 'PJ'
      ? '<span class="badge badge-blue">PJ</span>'
      : '<span class="badge badge-violet">PF</span>';
  }

  function companyLabel(row) {
    const company = row.empresas;
    if (!company) return 'SEM EMPRESA';
    return String(company.razao_social_nome || '') + (company.ativo === false ? ' (Inativo)' : '');
  }

  function statusBadge(ativo) {
    return ativo === false ? '<span class="badge badge-slate ml-1">Inativo</span>' : '';
  }

  function trashIcon() {
    return '<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"/></svg>';
  }

  function restoreIcon() {
    return '<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M3 12a9 9 0 1 0 2.64-6.36M3 5v5h5"/></svg>';
  }

  function rowsHtml(data) {
    const term = search.trim().toLowerCase();
    const filtered = !term
      ? data
      : data.filter((c) =>
        [c.razao_social_nome, c.cnpj_cpf, c.contato_whatsapp, companyLabel(c), c.inscricao_estadual]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(term)
      );

    if (!filtered.length) {
      return `<tr><td colspan="5">${RF.ui.empty({
        title: term ? 'Nenhum cliente encontrado' : 'Nenhum cliente cadastrado',
        message: term ? 'Ajuste a busca e tente novamente.' : 'Cadastre o primeiro cliente para começar a emitir ordens de serviço.',
        action: term ? '' : '<button type="button" class="btn-primary" data-new>Novo cliente</button>'
      })}</td></tr>`;
    }

    return filtered
      .map(
        (c) => `
        <tr>
          <td class="max-w-[180px] truncate text-xs text-slate-600" title="${U.escape(companyLabel(c))}">${U.escape(companyLabel(c))}</td>
          <td>
            <div class="flex items-center gap-3">
              <div class="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-xs font-bold text-slate-600">${U.escape(U.initials(c.razao_social_nome))}</div>
              <p class="truncate font-semibold text-slate-800">${U.escape(c.razao_social_nome)}${statusBadge(c.ativo)}</p>
            </div>
          </td>
          <td>${tipoBadge(c.tipo)}</td>
          <td class="whitespace-nowrap">${U.escape(c.contato_whatsapp || '—')}</td>
          <td class="text-right">
            <div class="flex justify-end gap-1">
              <button type="button" class="btn-icon" data-view="${c.id}" title="Visualizar">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
              <button type="button" class="btn-icon" data-edit="${c.id}" title="Editar">
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Z"/></svg>
              </button>
              <button type="button" class="btn-icon danger" data-del="${c.id}" title="${c.ativo === false ? 'Reativar' : 'Excluir'}">${c.ativo === false ? restoreIcon() : trashIcon()}</button>
            </div>
          </td>
        </tr>`
      )
      .join('');
  }

  async function loadCompanies() {
    const { data, error } = await sb
      .from('empresas')
      .select('id, razao_social_nome, ativo')
      .order('razao_social_nome', { ascending: true });
    companies = error ? [] : data || [];
  }

  async function refresh() {
    const tbody = document.getElementById('clientes-tbody');
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="5"><div class="space-y-2 p-2">${'<div class="skeleton h-8"></div>'.repeat(4)}</div></td></tr>`;
    const { data, error } = await sb
      .from('clientes')
      .select('*, empresas (razao_social_nome, ativo)')
      .order('razao_social_nome', { ascending: true });
    if (error) {
      tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-8 text-center text-sm text-rose-600">${U.escape(U.errorMessage(error))}</td></tr>`;
      return;
    }
    tbody.innerHTML = rowsHtml(data || []);
    bindRows(tbody, data || []);
    const countEl = document.getElementById('clientes-count');
    if (countEl) countEl.textContent = `${(data || []).length} cliente(s) cadastrado(s)`;
  }

  function bindRows(scope, data) {
    scope.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = data.find((c) => String(c.id) === btn.getAttribute('data-view'));
        if (row) openView(row);
      });
    });
    scope.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = data.find((c) => String(c.id) === btn.getAttribute('data-edit'));
        if (row) openForm(row);
      });
    });
    scope.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = data.find((c) => String(c.id) === btn.getAttribute('data-del'));
        if (row) toggleActive(row);
      });
    });
    scope.querySelectorAll('[data-new]').forEach((btn) => btn.addEventListener('click', () => openForm()));
  }

  function openView(row) {
    return RF.ui.openModal({
      title: row.razao_social_nome,
      subtitle: row.ativo === false ? 'Cliente inativo' : 'Cliente ativo',
      size: 'max-w-2xl',
      content: `
        <div class="grid gap-3 sm:grid-cols-2">
          ${RF.ui.infoRow('Empresa', U.escape(companyLabel(row)))}
          ${RF.ui.infoRow('Tipo', U.escape(row.tipo || 'PJ'))}
          ${RF.ui.infoRow('CNPJ/CPF', U.escape(row.cnpj_cpf || ''))}
          ${RF.ui.infoRow('CEP', U.escape(row.cep || ''))}
          ${RF.ui.infoRow('I.E.', U.escape(row.inscricao_estadual || ''))}
          ${RF.ui.infoRow('WhatsApp', U.escape(row.contato_whatsapp || ''))}
          ${RF.ui.infoRow('Situação', row.ativo === false ? 'Inativo' : 'Ativo')}
          ${RF.ui.infoRow('Coordenadas', Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
        ? U.escape(geo.formatCoords(row.latitude, row.longitude)) : '')}
          <div class="sm:col-span-2">${RF.ui.infoRow('Endereço', U.escape(row.endereco || ''))}</div>
        </div>`,
      footer: '<button type="button" class="btn-secondary" data-modal-close>Fechar</button>'
    });
  }

  function openForm(row) {
    const isEdit = !!row;
    const c = row || {
      tipo: 'PJ',
      razao_social_nome: '',
      cnpj_cpf: '',
      cep: '',
      inscricao_estadual: '',
      endereco: '',
      contato_whatsapp: '',
      empresa_id: null,
      latitude: null,
      longitude: null
    };
    const picked = {
      latitude: Number.isFinite(c.latitude) ? c.latitude : null,
      longitude: Number.isFinite(c.longitude) ? c.longitude : null
    };
    const modal = RF.ui.openModal({
      title: isEdit ? 'Editar cliente' : 'Novo cliente',
      subtitle: isEdit ? c.razao_social_nome : 'Preencha os dados do cliente PJ ou PF',
      size: 'max-w-2xl',
      content: `
        <form id="cliente-form" class="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div class="sm:col-span-6">
            <label class="label" for="cl-empresa">Empresa</label>
            <select id="cl-empresa" class="input">
              <option value="">SEM EMPRESA</option>
              ${companies.map((e) => `
                <option value="${e.id}" ${Number(c.empresa_id) === e.id ? 'selected' : ''}>${U.escape(e.razao_social_nome)}${e.ativo === false ? ' (Inativo)' : ''}</option>`).join('')}
            </select>
          </div>
          <div class="sm:col-span-2">
            <label class="label" for="cl-tipo">Tipo</label>
            <select id="cl-tipo" class="input" required>
              <option value="PJ" ${c.tipo === 'PJ' ? 'selected' : ''}>Pessoa Jurídica (PJ)</option>
              <option value="PF" ${c.tipo === 'PF' ? 'selected' : ''}>Pessoa Física (PF)</option>
            </select>
          </div>
          <div class="sm:col-span-4">
            <label class="label" for="cl-nome">Razão social / Nome</label>
            <input id="cl-nome" class="input" required maxlength="150" value="${U.escape(c.razao_social_nome)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="cl-doc">CNPJ / CPF</label>
            <input id="cl-doc" class="input" data-mask="${c.tipo === 'PJ' ? 'cnpj' : 'cpf'}" value="${U.escape(c.cnpj_cpf)}" />
          </div>
          <div class="sm:col-span-3">
            <label class="label" for="cl-ie">Inscrição estadual</label>
            <input id="cl-ie" class="input" maxlength="30" value="${U.escape(c.inscricao_estadual || '')}" />
          </div>
          <div class="sm:col-span-2">
            <label class="label" for="cl-cep">CEP</label>
            <input id="cl-cep" class="input" type="text" data-mask="cep" maxlength="9" value="${U.escape(c.cep || '')}" />
          </div>
          <div class="sm:col-span-4">
            <label class="label" for="cl-whats">Contato WhatsApp</label>
            <input id="cl-whats" class="input" data-mask="phone" value="${U.escape(c.contato_whatsapp)}" />
          </div>
          <div class="sm:col-span-6">
            <div class="mb-1 flex items-center justify-between gap-2">
              <label class="label" for="cl-end">Endereço</label>
              <button type="button" id="cl-mapa" class="btn-secondary">
                <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path stroke-linecap="round" stroke-linejoin="round" d="m9 20-6 4V6l6-4 6 4 6-4v18l-6 4Zm0-18v18m6-14v18" />
                </svg>
                Mapa
              </button>
            </div>
            <textarea id="cl-end" class="input min-h-[84px]" rows="2">${U.escape(c.endereco)}</textarea>
            <p class="mt-1 text-xs text-slate-500">Informe manualmente, preencha pelo CEP ou escolha o ponto no mapa.</p>
          </div>
        </form>`,
      footer: `
        <button type="button" class="btn-secondary" data-modal-close>Cancelar</button>
        <button type="submit" form="cliente-form" class="btn-primary" data-save>${isEdit ? 'Salvar alterações' : 'Cadastrar cliente'}</button>`,
      onMount(root, close) {
        const form = root.querySelector('#cliente-form');
        const tipo = root.querySelector('#cl-tipo');
        const doc = root.querySelector('#cl-doc');
        const company = root.querySelector('#cl-empresa');
        const cep = root.querySelector('#cl-cep');
        const address = root.querySelector('#cl-end');

        tipo.addEventListener('change', () => {
          doc.setAttribute('data-mask', tipo.value === 'PJ' ? 'cnpj' : 'cpf');
          doc.value = U.applyMask(doc.value, tipo.value === 'PJ' ? 'cnpj' : 'cpf');
        });

        const lookup = () => geo.lookupCep(cep, address);
        cep.addEventListener('input', geo.resetCepLookup);
        cep.addEventListener('blur', lookup);
        cep.addEventListener('change', lookup);
        root.querySelector('#cl-mapa').addEventListener('click', () => geo.openMapPicker(address, picked));

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (!form.reportValidity()) return;
          const saveBtn = root.querySelector('[data-save]');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando…';
          RF.ui.loading(true);

          const payload = {
            empresa_id: company.value ? Number(company.value) : null,
            tipo: tipo.value,
            razao_social_nome: root.querySelector('#cl-nome').value.trim(),
            cnpj_cpf: doc.value.trim() || null,
            cep: cep.value.trim() || null,
            inscricao_estadual: root.querySelector('#cl-ie').value.trim() || null,
            endereco: address.value.trim() || null,
            contato_whatsapp: root.querySelector('#cl-whats').value.trim() || null,
            latitude: picked.latitude,
            longitude: picked.longitude
          };

          try {
            if (isEdit) {
              const { error } = await sb.from('clientes').update(payload).eq('id', c.id);
              if (error) throw error;
            } else {
              const { error } = await sb.from('clientes').insert(payload);
              if (error) throw error;
            }
            close();
            RF.ui.toast(isEdit ? 'Cliente atualizado.' : 'Cliente cadastrado.');
            refresh();
          } catch (err) {
            RF.ui.toast(U.errorMessage(err), 'error');
          } finally {
            RF.ui.loading(false);
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Salvar alterações' : 'Cadastrar cliente';
          }
        });
      }
    });
    return modal;
  }

  async function toggleActive(row) {
    const reactivate = row.ativo === false;
    const ok = await RF.ui.confirm({
      title: reactivate ? 'Reativar cliente' : 'Inativar cliente',
      message: reactivate
        ? `Deseja reativar "${row.razao_social_nome}"?`
        : `Deseja inativar "${row.razao_social_nome}"? O registro será mantido e poderá ser reativado.`,
      confirmLabel: reactivate ? 'Reativar' : 'Inativar',
      danger: !reactivate
    });
    if (!ok) return;
    RF.ui.loading(true);
    const { error } = await sb
      .from('clientes')
      .update({ ativo: reactivate })
      .eq('id', row.id);
    RF.ui.loading(false);
    if (error) {
      RF.ui.toast(U.errorMessage(error), 'error');
      return;
    }
    RF.ui.toast(reactivate ? 'Cliente reativado.' : 'Cliente inativado. O registro foi mantido.');
    refresh();
  }

  RF.pages.clientes = {
    async render(container) {
      search = '';
      container.innerHTML = `
        ${RF.ui.pageHeader({
        title: 'Clientes',
        subtitle: 'Pessoas físicas e jurídicas atendidas',
        actions: `<button type="button" class="btn-primary" data-new>
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15"/></svg>
            Novo cliente
          </button>`
      })}
        <div class="card">
          <div class="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div class="relative w-full sm:max-w-xs">
              <svg class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"/></svg>
              <input id="clientes-search" class="input pl-9" placeholder="Buscar por empresa, nome, documento ou telefone" />
            </div>
            <p id="clientes-count" class="text-xs font-medium text-slate-500"></p>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Empresa</th><th>Nome do Cliente</th><th>Tipo</th><th>Contato WhatsApp</th><th></th></tr></thead>
              <tbody id="clientes-tbody"></tbody>
            </table>
          </div>
        </div>`;

      const input = container.querySelector('#clientes-search');
      input.addEventListener('input', U.debounce(() => {
        search = input.value;
        refresh();
      }, 180));
      container.querySelectorAll('[data-new]').forEach((btn) => btn.addEventListener('click', () => openForm()));

      await loadCompanies();
      await refresh();
    },
    openForm
  };
})();
