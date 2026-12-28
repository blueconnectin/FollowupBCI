/* Follow-up credit uses recorded work, independent of current assignment. */
(function(root) {
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'});
  function dateKey(date) {
    return dateFormatter.format(date);
  }
  function activity(records, names, period = 'all', now = new Date()) {
    const latest = Billing.latest(records);
    const eligible = new Set([...latest.values()].filter(Billing.isEligible).map(row => row.customerId));
    const today = dateKey(now);
    const start = period === 'all' ? '' : period === 'month' ? today.slice(0,7) + '-01' : period === 'week'
      ? dateKey(new Date(Date.parse(today + 'T12:00:00+07:00') - 6 * 86400000)) : today;
    const credits = new Map(names.map(name => [name,new Set()]));
    const team = new Set();
    const seen = new Set();
    for (const row of records) {
      if (!eligible.has(row.customerId)) continue;
      let events;
      try { events = JSON.parse(row.history || '[]'); } catch { continue; }
      if (!Array.isArray(events)) continue;
      for (const event of events) {
        if (!event || !event.officer || !Billing.statuses.includes(event.status) || event.status === Billing.statuses[0] ||
          !Number.isFinite(Date.parse(event.at))) continue;
        const key = dateKey(new Date(event.at));
        if (key < start || key > today || Date.parse(event.at) > now.getTime()) continue;
        const id = row.customerId + ':' + event.id;
        if (seen.has(id)) continue;
        seen.add(id);
        if (!credits.has(event.officer)) credits.set(event.officer,new Set());
        credits.get(event.officer).add(row.customerId);
        team.add(row.customerId);
      }
    }
    const ranking = [...credits].map(([name,ids]) => ({name,count:ids.size}))
      .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name,'id'));
    let rank = 0;
    ranking.forEach((item,index) => {
      if (index === 0 || ranking[index-1].count !== item.count) rank = index + 1;
      item.rank = item.count ? rank : 0;
    });
    return {ranking,total:team.size};
  }
  function workQueue(records, now = new Date()) {
    const current = [...Billing.latest(records).values()].filter(row => Billing.isEligible(row) && row.paymentStatus !== 'Sudah bayar');
    const today = dateKey(now);
    const due = current.filter(row => row.reminder && row.reminder <= today);
    return {
      active: current.length,
      pending: current.filter(row => row.status === Billing.statuses[0]).length,
      due: due.length,
      overdue: due.filter(row => row.reminder < today).length,
      verify: current.filter(row => row.paymentStatus === 'Menunggu verifikasi').length
    };
  }
  function prioritize(records, all, now = new Date()) {
    const today = dateKey(now), current = Billing.latest(all);
    const rank = row => {
      if (!Billing.isEligible(row) || current.get(row.customerId)?.id !== row.id || row.paymentStatus === 'Sudah bayar') return 4;
      if (row.reminder && row.reminder < today) return 0;
      if (row.reminder === today) return 1;
      if (row.status === Billing.statuses[0]) return 2;
      return 3;
    };
    const days = row => /^\d+$/.test(String(row.isolationDays ?? '')) && Number.isSafeInteger(Number(row.isolationDays)) ? Number(row.isolationDays) : -1;
    return [...records].sort((a,b) => {
      const left = rank(a), right = rank(b);
      if (left !== right) return left - right;
      if (left === 4) return 0;
      if (left < 2 && a.reminder !== b.reminder) return a.reminder.localeCompare(b.reminder);
      return days(b) - days(a);
    });
  }
  function csvActivity(data) {
    const cell = value => {
      let text = String(value ?? '');
      if (/^[\s]*[=+\-@]/.test(text)) text = "'" + text;
      return '"' + text.replaceAll('"', '""') + '"';
    };
    return '\ufeff' + [['Petugas','Pelanggan ditindaklanjuti','Peringkat'], ...data.ranking.map(r => [r.name,r.count,r.rank || ''])].map(r => r.map(cell).join(',')).join('\r\n');
  }
  root.FollowupActivity = {activity,dateKey,workQueue,prioritize,csvActivity};
})(globalThis);
