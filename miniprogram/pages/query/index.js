const app = getApp();

Page({
  data: {
    qmode: 'meal', // meal=订餐查询 visit=我的来访
    code: '',
    phone: '',
    mealDate: '',
    orders: [],
    routeMaps: {},
    placeNames: { canteen: '员工食堂', executive: '高管餐厅' },
    loaded: false,
    visits: [],
    visitsLoaded: false
  },

  onLoad(options) {
    this.setData({ code: options.code || '' });
    if (options.code) this.query();
    if (options.tab === 'visit') { this.setData({ qmode: 'visit' }); this.loadVisits(); }
  },

  switchTab(e) {
    const mode = e.currentTarget.dataset.mode;
    this.setData({ qmode: mode });
    if (mode === 'visit') this.loadVisits();
  },

  onInput(e) {
    this.setData({ [e.currentTarget.dataset.field]: e.detail.value });
  },

  onDateChange(e) {
    this.setData({ mealDate: e.detail.value });
  },

  query() {
    const { code, phone, mealDate } = this.data;
    if (!code && !(phone && mealDate)) return wx.showToast({ title: '请输入凭证码，或手机号+用餐日期', icon: 'none' });
    app.request({
      url: '/api/order/query',
      method: 'POST',
      data: code ? { query_code: code } : { phone, meal_date: mealDate }
    }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg, icon: 'none' });
      const orders = r.data.orders.map(o => ({
        ...o,
        mealTypeStr: o.meal_type.split(',').map(m => ({ breakfast: '早餐', lunch: '午餐', dinner: '晚餐' }[m])).join('、'),
        placeStr: o.assigned_place ? r.data.placeNames[o.assigned_place] : '',
        imgs: o.assigned_place ? (r.data.routeMaps[o.assigned_place] || []).filter(x => x.img_path).map(x => x.img_path) : [],
        entryDesc: o.assigned_place ? ((r.data.routeMaps[o.assigned_place] || []).find(x => x.sort === 0) || {}).entry_desc || '' : '',
        statusText: o.status === 'pending' ? '⏳ 待分配' : o.status === 'assigned' ? '✅ 已分配' : o.status === 'cancelled' ? '🚫 已取消' : '❌ 已拒绝',
        canCancel: !!o.can_cancel
      }));
      this.setData({ orders, loaded: true });
    });
  },

  // 取消就餐（截止时间前可操作，后端二次校验）
  cancelOrder(e) {
    const { id, code } = e.currentTarget.dataset;
    wx.showModal({
      title: '取消就餐',
      content: `确认取消凭证码 ${code} 的订餐？区域接待人员会收到取消通知。`,
      success: res => {
        if (!res.confirm) return;
        app.request({ url: '/api/order/cancel', method: 'POST', data: { id } }).then(r => {
          if (r.code === 0) {
            wx.showToast({ title: '已取消就餐', icon: 'success' });
            this.query();
          } else {
            wx.showModal({ title: '取消失败', content: r.msg, showCancel: false });
          }
        });
      }
    });
  },

  // ===== 我的来访 =====
  loadVisits() {
    app.request({ url: '/api/visit/my' }).then(r => {
      if (r.code !== 0) return wx.showToast({ title: r.msg || '加载失败', icon: 'none' });
      const visits = r.data.map(v => ({
        ...v,
        statusText: { pending: '⏳ 待被访人确认', confirmed: '✅ 被访人已确认', declined: '❌ 被访人无法接待', cancelled: '🚫 已取消' }[v.status] || v.status,
        canCancel: !!v.can_cancel
      }));
      this.setData({ visits, visitsLoaded: true });
    });
  },

  cancelVisit(e) {
    const { id, code } = e.currentTarget.dataset;
    wx.showModal({
      title: '取消来访',
      content: `确认取消登记码 ${code} 的来访？门卫会收到撤放行通知。`,
      success: res => {
        if (!res.confirm) return;
        app.request({ url: '/api/visit/cancel', method: 'POST', data: { id } }).then(r => {
          if (r.code === 0) {
            wx.showToast({ title: '已取消来访', icon: 'success' });
            this.loadVisits();
          } else {
            wx.showModal({ title: '取消失败', content: r.msg, showCancel: false });
          }
        });
      }
    });
  },

  previewImg(e) {
    const { urls, current } = e.currentTarget.dataset;
    wx.previewImage({ urls, current });
  }
});
