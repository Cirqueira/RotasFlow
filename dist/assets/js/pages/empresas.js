/* RotasFlow — cadastro de empresas (PF/PJ) com mapa OpenStreetMap */
RF.pages.empresas = (function () {
  const U = RF.utils;
  const sb = RF.supabase;
  const geo = RF.geo;
  let search = '';
  let listRoot = null;

  async function load() {
    const container = listRoot;
    if (!container) return;
    container.innerHTML = '<div class="card p-6 text-sm text-slate-500">Carregando empresas…</div>';
    const { data, error } = await sb
      .from('empresas')
      .select('*')
      .order('razao_social_nome', { ascending: true });
    if (error) {
      container.innerHTML = `<div class="card p-6 text-sm text-red-600">${U.escape(U.errorMessage(error))}</div>`;
      return;
    }

    const rows = (data || []).filter((e) => {
      if (!search) return true;
      return [e.razao_social_nome, e.cnpj_cpf, e.cep, e.inscricao_estadual, e.endereco]
        .some((v) => String(v || '').toLowerCase().includes(search));
    });

    container.innerHTML = `
      <div class="card overflow-hidden">
        <div class="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div class="relative sm:max-w-xs">
            <input id="emp-search" class="input pl-9" type="search" placeholder="Buscar empresa, CEP ou documento"
              value="${U.escape(search)}" />
            <svg class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 24 24"
              fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8" /><path stroke-linecap="round" d="m21 21-3.5-3.5" />
            </svg>
          </div>
          <p class="text-xs text-slate-500">${rows.length} registro(s)</p>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
                <th class="px-4 py-3 font-semibold">Nome</th>
                <th class="px-4 py-3 font-semibold">Tipo</th>
                <th class="px-4 py-3 text-right font-semibold">Ações</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map((e) => `
                <tr class="border-b border-slate-50 last:border-0 hover:bg-slate-50/60">
                  <td class="px-4 py-3">
                    <p class="font-semibold text-slate-800">${U.escape(e.razao_social_nome)}</p>
                    <p class="text-xs text-slate-500">${U.escape(e.cnpj_cpf || e.cep || e.endereco || '')}</p>
                  </td>
                  <td class="px-4 py-3">
                    <span class="badge ${e.tipo === 'PF' ? 'badge-blue' : 'badge-emerald'}">${U.escape(e.tipo || 'PJ')}</span>
                    ${e.ativo ? '' : '<span class="badge badge-slate ml-1">Inativo</span>'}
                  </td>
                  <td class="px-4 py-3">
                    <div class="flex justify-end gap-1">
                      <button class="btn-icon" data-view="${e.id}" title="Visualizar" aria-label="Visualizar">
                        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      </button>
                      <button class="btn-icon" data-edit="${e.id}" title="Editar" aria-label="Editar">
                        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                        </svg>
                      </button>
                      <button class="btn-icon hover:text-red-600" data-del="${e.id}" title="Excluir" aria-label="Excluir">
                        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 11v5m4-5v5" />
                        </svg>
                      </button>
                    </div>
                  </td>
                </tr>`).join('') : `
                <tr>
                  <td colspan="3" class="px-4 py-10 text-center text-sm text-slate-500">
                    Nenhuma empresa encontrada.
                  </td>
                </tr>`}
            </tbody>
          </table>
        </div>
      </div>`;

    const searchEl = document.getElementById('emp-search');
    searchEl.addEventListener('input', U.debounce((e) => {
      search = e.target.value.trim().toLowerCase();
      load();
    }, 300));

    container.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const e = (data || []).find((item) => item.id === Number(btn.dataset.view));
        if (!e) return;
        RF.ui.openModal({
          title: e.razao_social_nome,
          subtitle: e.ativo ? 'Empresa ativa' : 'Empresa inativa',
          size: 'max-w-2xl',
          content: `
            <div class="grid gap-3 sm:grid-cols-2">
              ${RF.ui.infoRow('Tipo', U.escape(e.tipo || 'PJ'))}
              ${RF.ui.infoRow('CNPJ/CPF', U.escape(e.cnpj_cpf || ''))}
              ${RF.ui.infoRow('CEP', U.escape(e.cep || ''))}
              ${RF.ui.infoRow('I.E./R.G.', U.escape(e.inscricao_estadual || ''))}
              ${RF.ui.infoRow('WhatsApp', U.escape(e.contato_whatsapp || ''))}
              ${RF.ui.infoRow('Coordenadas', Number.isFinite(e.latitude) && Number.isFinite(e.longitude)
                ? U.escape(geo.formatCoords(e.latitude, e.longitude)) : '')}
              <div class="sm:col-span-2">${RF.ui.infoRow('Endereço', U.escape(e.endereco || ''))}</div>
            </div>`,
          footer: '<button type="button" data-modal-close class="btn-secondary">Fechar</button>'
        });
      });
    });

    container.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const e = (data || []).find((item) => item.id === Number(btn.dataset.edit));
        if (e) openForm(e);
      });
    });

    container.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const e = (data || []).find((item) => item.id === Number(btn.dataset.del));
        if (!e) return;
        const action = e.ativo ? 'inativar' : 'reativar';
        const ok = await RF.ui.confirm({
          title: e.ativo ? 'Inativar empresa' : 'Reativar empresa',
          message: `Deseja ${action} "${e.razao_social_nome}"? O registro será mantido.`,
          confirmLabel: e.ativo ? 'Inativar' : 'Reativar',
          danger: !!e.ativo
        });
        if (!ok) return;
        const { error: saveError } = await sb
          .from('empresas')
          .update({ ativo: !e.ativo })
          .eq('id', e.id);
        if (saveError) {
          RF.ui.toast(U.errorMessage(saveError), 'error');
          return;
        }
        RF.ui.toast(`Empresa ${action === 'inativar' ? 'inativada' : 'reativada'} com sucesso.`);
        load();
      });
    });
  }

  function openForm(edit) {
    const e = edit || {
      tipo: 'PJ',
      razao_social_nome: '',
      cnpj_cpf: '',
      cep: '',
      inscricao_estadual: '',
      endereco: '',
      contato_whatsapp: '',
      latitude: null,
      longitude: null
    };
    const isEdit = !!edit;
    const picked = {
      latitude: Number.isFinite(e.latitude) ? e.latitude : null,
      longitude: Number.isFinite(e.longitude) ? e.longitude : null
    };

    RF.ui.openModal({
      title: isEdit ? 'Editar empresa' : 'Nova empresa',
      subtitle: 'Campos em maiúsculas. Somente nome é obrigatório.',
      size: 'max-w-3xl',
      content: `
        <form id="emp-form" class="space-y-4" onsubmit="return false">
          <div class="grid gap-4 sm:grid-cols-6">
            <div class="sm:col-span-2">
              <label class="label" for="emp-tipo">Tipo</label>
              <select id="emp-tipo" class="input">
                <option value="PJ" ${e.tipo === 'PF' ? '' : 'selected'}>PJ</option>
                <option value="PF" ${e.tipo === 'PF' ? 'selected' : ''}>PF</option>
              </select>
            </div>
            <div class="sm:col-span-4">
              <label class="label" for="emp-nome">Razão social / Nome <span class="text-red-500">*</span></label>
              <input id="emp-nome" class="input" type="text" maxlength="150" required value="${U.escape(e.razao_social_nome || '')}" />
            </div>
            <div class="sm:col-span-3">
              <label class="label" for="emp-doc">CNPJ/CPF</label>
              <input id="emp-doc" class="input" type="text" data-mask="cpfcnpj" value="${U.escape(e.cnpj_cpf || '')}" />
            </div>
            <div class="sm:col-span-3">
              <label class="label" for="emp-ie">I.E./R.G.</label>
              <input id="emp-ie" class="input" type="text" maxlength="30" value="${U.escape(e.inscricao_estadual || '')}" />
            </div>
            <div class="sm:col-span-2">
              <label class="label" for="emp-cep">CEP</label>
              <input id="emp-cep" class="input" type="text" data-mask="cep" maxlength="9" value="${U.escape(e.cep || '')}" />
            </div>
            <div class="sm:col-span-4">
              <label class="label" for="emp-whats">WhatsApp</label>
              <input id="emp-whats" class="input" type="tel" data-mask="phone" value="${U.escape(e.contato_whatsapp || '')}" />
            </div>
            <div class="sm:col-span-6">
              <div class="mb-1 flex items-center justify-between gap-2">
                <label class="label" for="emp-endereco">Endereço</label>
                <button type="button" id="emp-mapa" class="btn-secondary">
                  <svg class="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path stroke-linecap="round" stroke-linejoin="round" d="m9 20-6 4V6l6-4 6 4 6-4v18l-6 4Zm0-18v18m6-14v18" />
                  </svg>
                  Mapa
                </button>
              </div>
              <textarea id="emp-endereco" class="input min-h-[84px]" maxlength="500">${U.escape(e.endereco || '')}</textarea>
              <p class="mt-1 text-xs text-slate-500">Informe manualmente, preencha pelo CEP ou escolha o ponto no mapa.</p>
            </div>
          </div>
        </form>`,
      footer: `
        <button type="button" data-modal-close class="btn-secondary">Cancelar</button>
        <button type="button" data-save class="btn-primary">Salvar</button>`,
      onMount(root, close) {
        const form = root.querySelector('#emp-form');
        const tipoEl = root.querySelector('#emp-tipo');
        const docEl = root.querySelector('#emp-doc');
        const cepEl = root.querySelector('#emp-cep');
        const addressEl = root.querySelector('#emp-endereco');

        docEl.dataset.mask = tipoEl.value === 'PF' ? 'cpf' : 'cnpj';
        tipoEl.addEventListener('change', () => {
          docEl.dataset.mask = tipoEl.value === 'PF' ? 'cpf' : 'cnpj';
        });

        const lookup = () => geo.lookupCep(cepEl, addressEl);
        cepEl.addEventListener('input', geo.resetCepLookup);
        cepEl.addEventListener('blur', lookup);
        cepEl.addEventListener('change', lookup);

        root.querySelector('#emp-mapa').addEventListener('click', () => geo.openMapPicker(addressEl, picked));

        root.querySelector('[data-save]').addEventListener('click', async () => {
          if (!form.reportValidity()) return;
          const payload = {
            tipo: tipoEl.value,
            razao_social_nome: root.querySelector('#emp-nome').value.trim().toUpperCase(),
            cnpj_cpf: docEl.value.trim() || null,
            cep: cepEl.value.trim() || null,
            inscricao_estadual: root.querySelector('#emp-ie').value.trim() || null,
            endereco: addressEl.value.trim() || null,
            contato_whatsapp: root.querySelector('#emp-whats').value.trim() || null,
            latitude: picked.latitude,
            longitude: picked.longitude
          };
          if (!payload.razao_social_nome) {
            RF.ui.toast('Informe a razão social ou nome.', 'warning');
            return;
          }
          const query = isEdit
            ? sb.from('empresas').update(payload).eq('id', e.id)
            : sb.from('empresas').insert(payload);
          const { error: saveError } = await query;
          if (saveError) {
            RF.ui.toast(U.errorMessage(saveError), 'error');
            return;
          }
          RF.ui.toast(isEdit ? 'Empresa atualizada com sucesso.' : 'Empresa cadastrada com sucesso.');
          close();
          load();
        });
      }
    });
  }

  return {
    async render(container) {
      search = '';
      container.innerHTML = `
        ${RF.ui.pageHeader({
          title: 'Empresas',
          subtitle: 'Cadastro de empresas PF e PJ',
          actions: '<button type="button" id="emp-new" class="btn-primary">Nova empresa</button>'
        })}
        <div id="emp-list"></div>`;
      listRoot = container.querySelector('#emp-list');
      container.querySelector('#emp-new').addEventListener('click', () => openForm(null));
      await load();
    },
    openForm: openForm
  };
})();
