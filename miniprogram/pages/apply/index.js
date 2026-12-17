const app = getApp();
const MEALS = [
  { key: 'breakfast', name: '早餐', on: false },
  { key: 'lunch', name: '午餐', on: false },
  { key: 'dinner', name: '晚餐', on: false }
];

Page({
  data: {
    step: 'select', // select=选择入口 form=表单填写
    mode: 'meal', // meal=就餐填报 visit=来访登记
    meals: MEALS,
    dates: [],
    dateIndex: 0,
    depts: [],
    deptIndex: -1,
    areas: [],
    areaIndex: -1,
    placeOptions: [{ code: 'unknown', name: '不确定，由管理员分配' }],
    placeIndex: 0,
    form: { name: '', phone: '', company: '', visit_to: '', headcount: 1, remark: '' },
    submitting: false,
    success: false,
    queryCode: '',
    selfAssigned: false,
    selfPlaceName: '',
    // 来访登记
    vdates: [],
    vdateIndex: 0,
    arriveTime: '',
    vform: { name: '', phone: '', company: '', host_person: '', host_phone: '', reason: '' },
    vdeptIndex: -1,
    vAreaName: '',       // 当前被访部门对应的区域名（只读展示，部门自带区域属性）
    vAreaLoc: null,      // 当前区域的地点 {name, latitude, longitude}（点击打开地图导航）
    submittingVisit: false,
    visitSuccess: false,
    visitCode: ''
  },

  onLoad() {
    // 未来 7 天日期（就餐与来访共用结构）
    const mk = () => {
      const arr = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(Date.now() + i * 86400000);
        const week = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
        arr.push({
          value: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
          label: `${d.getMonth() + 1}月${d.getDate()}日 周${week}`
        });
      }
      return arr;
    };
    this.setData({ dates: mk(), vdates: mk() });
  },

  onShow() {
    // 每次进入页面都刷新部门/区域选项和用户信息（管理端新增后重新进入即生效）
    app.request({ url: '/api/config' }).then(r => {
      if (r.code === 0) {
        const placeOptions = [{ code: 'unknown', name: '不确定，由管理员分配' }].concat(r.data.places || []);
        // depts: [{name, area_id, area_name}] 部门自带区域属性
        this.setData({ depts: r.data.host_depts || [], areas: r.data.areas || [], placeOptions });
        // 回显已选部门的区域与地点
        const curDept = this.data.depts[this.data.vdeptIndex];
        const loc = curDept ? this.locForDept(curDept) : null;
        this.setData({ vAreaName: curDept ? (curDept.area_name || '') : '', vAreaLoc: loc });
        if (!(r.data.areas || []).length) {
          wx.showToast({ title: '区域未配置，请联系管理员', icon: 'none' });
        }
      }
    });
    const u = app.globalData.userInfo;
    if (u && (u.name || u.phone)) {
      this.setData({ 'form.name': u.name, 'form.phone': u.phone, 'vform.name': u.name, 'vform.phone': u.phone });
    }
  },

  chooseMode(e) {
    this.setData({ mode: e.currentTarget.dataset.mode, step: 'form', success: false, visitSuccess: false });
  },

  backToSelect() {
    this.setData({ step: 'select', success: false, visitSuccess: false });
  },

  switchMode(e) {
    this.setData({ mode: e.currentTarget.dataset.mode, success: false, visitSuccess: false });
  },

  onDeptChange(e) {
    this.setData({ deptIndex: +e.detail.value });
  },

  onAreaChange(e) {
    this.setData({ areaIndex: +e.detail.value });
  },

  onPlaceChange(e) {
    this.setData({ placeIndex: +e.detail.value });
  },

  onInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ [`form.${f}`]: e.detail.value });
  },

  onVisitInput(e) {
    const f = e.currentTarget.dataset.field;
    this.setData({ [`vform.${f}`]: e.detail.value });
  },

  onDateChange(e) { this.setData({ dateIndex: +e.detail.value }); },
  onVDateChange(e) { this.setData({ vdateIndex: +e.detail.value }); },
  onArriveChange(e) { this.setData({ arriveTime: e.detail.value }); },
  onVDeptChange(e) {
    const idx = +e.detail.value;
    const dept = this.data.depts[idx];
    const hasArea = dept && dept.area_id;
    this.setData({ vdeptIndex: idx, vAreaName: hasArea ? (dept.area_name || '') : '', vAreaLoc: dept ? this.locForDept(dept) : null });
    if (!hasArea) wx.showToast({ title: '该部门未设置所属区域', icon: 'none' });
  },

  // 按部门找区域地点（/config 的 areas 已带 location_name/latitude/longitude）
  locForDept(dept) {
    const a = (this.data.areas || []).find(x => x.id === dept.area_id);
    if (!a || !a.location_name || !a.latitude || !a.longitude) return null;
    return { name: a.location_name, latitude: Number(a.latitude), longitude: Number(a.longitude) };
  },

  // 点击详细地点 → 微信内置地图（可直接导航）
  openAreaMap() {
    const loc = this.data.vAreaLoc;
    if (!loc) return;
    wx.openLocation({ latitude: loc.latitude, longitude: loc.longitude, name: loc.name, address: (this.data.vAreaName || '') + ' ' + loc.name, scale: 16 });
  },

  toggleMeal(e) {
    const k = e.currentTarget.dataset.key;
    this.setData({ meals: this.data.meals.map(m => m.key === k ? { ...m, on: !m.on } : m) });
  },

  // 手机号一键授权（就餐/来访共用，target 区分写入哪个表单）
  onGetPhone(e) {
    const target = e.currentTarget.dataset.target || 'form';
    if (!e.detail.code) {
      const why = (e.detail.errMsg || '').includes('deny') || (e.detail.errMsg || '').includes('no permission')
        ? '小程序未获得手机号权限（需企业认证）'
        : '未授权（可手动输入手机号）';
      wx.showToast({ title: why, icon: 'none' });
      console.warn('getPhoneNumber fail:', e.detail.errMsg);
      return;
    }
    app.request({ url: '/api/wx/phone', method: 'POST', data: { code: e.detail.code, name: this.data[target].name } })
      .then(r => {
        if (r.code === 0) this.setData({ [`${target}.phone`]: r.data.phone });
        else wx.showToast({ title: r.msg || '获取手机号失败', icon: 'none' });
      });
  },

  validate() {
    const f = this.data.form;
    if (!f.name.trim()) return '请填写姓名';
    if (!f.phone.trim()) return '请填写电话';
    if (!/^1[3-9]\d{9}$/.test(f.phone.trim())) return '手机号格式不正确';
    if (!f.company.trim()) return '请填写工作单位/部门';
    if (this.data.areaIndex < 0) return '请选择到访区域';
    if (!f.visit_to.trim()) return '请填写被访问人';
    if (this.data.deptIndex < 0) return '请选择被访部门';
    if (!this.data.meals.some(m => m.on)) return '请选择用餐餐别';
    return null;
  },

  submit() {
    const err = this.validate();
    if (err) return wx.showToast({ title: err, icon: 'none' });
    // 先请求订阅授权（一次授权一条，攒额度），失败不阻塞提交
    try {
      const templateId = require('../../config').subTemplateId;
      if (templateId && wx.requestSubscribeMessage) {
        wx.requestSubscribeMessage({ tmplIds: [templateId], complete: () => this.doSubmit() });
        return;
      }
    } catch (e) { /* ignore */ }
    this.doSubmit();
  },

  doSubmit() {
    this.setData({ submitting: true });
    app.request({
      url: '/api/order',
      method: 'POST',
      data: {
        meal_date: this.data.dates[this.data.dateIndex].value,
        meal_type: this.data.meals.filter(m => m.on).map(m => m.key).join(','),
        ...this.data.form,
        area_id: this.data.areas[this.data.areaIndex]?.id,
        headcount: +this.data.form.headcount || 1,
        host_dept: this.data.depts[this.data.deptIndex]?.name,
        place: this.data.placeOptions[this.data.placeIndex]?.code || 'unknown'
      }
    }).then(r => {
      this.setData({ submitting: false });
      if (r.code === 0) {
        this.setData({
          success: true,
          queryCode: r.data.query_code,
          selfAssigned: !!r.data.self_assigned,
          selfPlaceName: r.data.place_name || ''
        });
      } else {
        wx.showModal({ title: '提交失败', content: r.msg, showCancel: false });
      }
    }).catch(() => {
      this.setData({ submitting: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  again() {
    this.setData({ success: false, queryCode: '', meals: MEALS.map(m => ({ ...m, on: false })), deptIndex: -1, areaIndex: -1, placeIndex: 0, selfAssigned: false, selfPlaceName: '', 'form.remark': '', 'form.visit_to': '' });
  },

  goQuery() {
    // 选择页入口：不带凭证码，直接进查询页（自动显示本人记录）；成功页入口：带码定位
    const code = this.data.queryCode ? '?code=' + this.data.queryCode : '';
    wx.navigateTo({ url: '/pages/query/index' + code });
  },

  // ===== 来访登记 =====
  validateVisit() {
    const f = this.data.vform;
    if (!f.name.trim()) return '请填写姓名';
    if (!f.phone.trim()) return '请填写电话';
    if (!/^1[3-9]\d{9}$/.test(f.phone.trim())) return '手机号格式不正确';
    if (!f.company.trim()) return '请填写工作单位/部门';
    if (this.data.vdeptIndex < 0) return '请选择被访部门';
    if (!f.host_person.trim()) return '请填写被访人姓名';
    if (!f.host_phone.trim()) return '请填写被访人电话';
    if (!/^1[3-9]\d{9}$/.test(f.host_phone.trim())) return '被访人手机号格式不正确';
    if (!this.data.arriveTime) return '请选择预计到达时间';
    return null;
  },

  submitVisit() {
    const err = this.validateVisit();
    if (err) return wx.showToast({ title: err, icon: 'none' });
    this.setData({ submittingVisit: true });
    app.request({
      url: '/api/visit',
      method: 'POST',
      data: {
        visit_date: this.data.vdates[this.data.vdateIndex].value,
        arrive_time: this.data.arriveTime,
        ...this.data.vform,
        host_dept: this.data.depts[this.data.vdeptIndex]?.name
      }
    }).then(r => {
      this.setData({ submittingVisit: false });
      if (r.code === 0) {
        this.setData({ visitSuccess: true, visitCode: r.data.code });
      } else {
        wx.showModal({ title: '提交失败', content: r.msg, showCancel: false });
      }
    }).catch(() => {
      this.setData({ submittingVisit: false });
      wx.showToast({ title: '网络异常，请重试', icon: 'none' });
    });
  },

  againVisit() {
    this.setData({
      visitSuccess: false, visitCode: '', vdateIndex: 0, arriveTime: '', vdeptIndex: -1, vAreaName: '', vAreaLoc: null,
      'vform.host_person': '', 'vform.host_phone': '', 'vform.reason': ''
    });
  }
});
