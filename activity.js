/* Follow-up credit uses recorded work, independent of current assignment. */
(function(root) {
  const activeAgain = 'Aktif Kembali';
  const historicalStatuses = [...Billing.statuses.slice(1), activeAgain];
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'});
  function dateKey(date) {
    return dateFormatter.format(date);
  }
  function collectActivity(records, names, period = 'all', now = new Date(), eligibleRows = [...Billing.latest(records).values()].filter(Billing.isEligible)) {
    const eligible = new Set(eligibleRows.map(row => row.customerId));
    const currentTime = now.getTime();
    let nextEventAt = Infinity;
    const today = dateKey(now);
    const start = period === 'all' ? '' : period === 'month' ? today.slice(0,7) + '-01' : period === 'week'
      ? dateKey(new Date(Date.parse(today + 'T12:00:00+07:00') - 6 * 86400000)) : today;
    const credits = new Map(names.map(name => [name,new Map()]));
    const team = new Map();
    // A customer has one latest valid recorded result per officer and one for the team.
    // Tie-break by billing cycle then event ID so input order cannot change the outcome.
    function remember(map, row, event) {
      const prior = map.get(row.customerId);
      const at = Date.parse(event.at);
      if (!prior || at > prior.at || (at === prior.at &&
          (Number(row.billingCycle) > Number(prior.row.billingCycle) ||
           (Number(row.billingCycle) === Number(prior.row.billingCycle) && String(event.id) > String(prior.event.id))))) {
        map.set(row.customerId, {row,event,at});
      }
    }
    const seen = new Map();
    // If a backup/sync copied an event to another billing cycle, attribute it
    // to the earliest recorded cycle, not whichever row happened to arrive first.
    function original(a, b) {
      const cycleA = Number(a.row.billingCycle), cycleB = Number(b.row.billingCycle);
      if (Number.isFinite(cycleA) && Number.isFinite(cycleB) && cycleA !== cycleB) return cycleA < cycleB;
      const timeA = Date.parse(a.event.at), timeB = Date.parse(b.event.at);
      if (timeA !== timeB) return timeA < timeB;
      return JSON.stringify([a.row.id,a.event.officer,a.event.status]) < JSON.stringify([b.row.id,b.event.officer,b.event.status]);
    }
    for (const row of records) {
      if (!eligible.has(row.customerId)) continue;
      let events;
      try { events = JSON.parse(row.history || '[]'); } catch { continue; }
      if (!Array.isArray(events)) continue;
      for (const event of events) {
        if (!event || !event.officer || !Billing.statuses.includes(event.status) || event.status === Billing.statuses[0]) continue;
        const at = Date.parse(event.at);
        if (!Number.isFinite(at)) continue;
        if (at > currentTime) {
          nextEventAt = Math.min(nextEventAt, at);
          continue;
        }
        const key = dateKey(new Date(at));
        if (key < start || key > today) continue;
        const id = row.customerId + ':' + event.id;
        const candidate = {row,event};
        if (!seen.has(id) || original(candidate, seen.get(id))) seen.set(id,candidate);
      }
    }
    for (const {row,event} of seen.values()) {
      if (!credits.has(event.officer)) credits.set(event.officer,new Map());
      remember(credits.get(event.officer), row, event);
      remember(team, row, event);
    }
    const ranking = [...credits].map(([name,ids]) => ({name,count:ids.size}))
      .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name,'id'));
    let rank = 0;
    ranking.forEach((item,index) => {
      if (index === 0 || ranking[index-1].count !== item.count) rank = index + 1;
      item.rank = item.count ? rank : 0;
    });
    return {ranking,total:team.size,team,credits,nextEventAt};
  }
  function activity(records, names, period = 'all', now = new Date()) {
    const {ranking,total} = collectActivity(records,names,period,now);
    return {ranking,total};
  }
  // The cumulative report deliberately uses the exact same credit ledger as the ranking.
  // Break the unique team total into disjoint cohorts based on the most recent billing cycle.
  function historicalSummary(records, names, now = new Date(), snapshot = summarizeBilling(records)) {
    const {ranking,total,team,credits,nextEventAt} = collectActivity(records,names,'all',now,snapshot.eligible);
    const paid = new Set(snapshot.paid.map(row => row.customerId));
    const activeFollowed = new Set(snapshot.active.filter(row => row.status !== Billing.statuses[0]).map(row => row.customerId));
    let current = 0, confirmed = 0, earlier = 0;
    for (const id of team.keys()) {
      if (paid.has(id)) confirmed++;
      else if (activeFollowed.has(id)) current++;
      else earlier++;
    }
    // Never interpret a reported payment as confirmed; use the authoritative
    // payment state of the billing cycle on which the follow-up was recorded.
    // A later cycle without a follow-up does not erase the historical outcome.
    function categorize(entries) {
      const counts = new Map(historicalStatuses.map(status => [status,0]));
      const results = new Map();
      for (const [id,{row,event}] of entries) {
        const status = Billing.customerStatus(row) === 'AKTIF KEMBALI' ? activeAgain : event.status;
        counts.set(status,counts.get(status)+1);
        results.set(id,{row,status});
      }
      return {counts,results};
    }
    const {counts:outcomes,results} = categorize(team);
    const officerDetails = new Map([...credits].map(([name,entries]) => [name,categorize(entries)]));
    return {ranking,total,current,confirmed,earlier,outcomes,results,officerDetails,nextEventAt};
  }
  // Separate current collection work from completed payments and excluded customers.
  // Keep both views on the same latest-cycle snapshot, never on archived cycles.
  function summarizeBilling(records, index = Billing.latest(records)) {
    const latest = [...index.values()];
    const eligible = latest.filter(Billing.isEligible);
    const paid = eligible.filter(row => row.paymentStatus === 'Sudah bayar');
    const active = eligible.filter(row => row.paymentStatus !== 'Sudah bayar');
    const outcomes = new Map(Billing.statuses.map(status => [status,0]));
    const customerStatuses = new Map();
    for (const row of latest) {
      const status = Billing.customerStatus(row);
      customerStatuses.set(status,(customerStatuses.get(status)||0)+1);
    }
    for (const row of active) outcomes.set(row.status,(outcomes.get(row.status)||0)+1);
    return {latest,eligible,paid,active,outcomes,customerStatuses,
      followedUp:active.length-(outcomes.get(Billing.statuses[0])||0)};
  }
  function workQueue(records, now = new Date(), snapshot = summarizeBilling(records)) {
    const current = snapshot.active;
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
  function prioritize(records, all, now = new Date(), current = Billing.latest(all)) {
    const today = dateKey(now);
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
  root.FollowupActivity = {activity,historicalSummary,historicalStatuses,activeAgain,dateKey,summarizeBilling,workQueue,prioritize,csvActivity};
})(globalThis);
