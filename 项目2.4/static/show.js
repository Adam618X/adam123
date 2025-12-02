// 全局变量
let navBarOpen = true;
let isDragging = false;
let offsetX, offsetY;
let currentX = 0;
let currentY = 100;
let likedDishes = [];
let detailViewCounts = JSON.parse(localStorage.getItem('dishDetailViews')) || {};
let imageViewTimes = JSON.parse(localStorage.getItem('imageViewTimes')) || {};
let currentViewStartTime = null;
let currentViewDishName = null;
let pendingSyncCounts = JSON.parse(localStorage.getItem('pendingDishViews')) || [];
let data = {};
let lastBehaviorUpdate = 0;
let loginDishStats = [];
let baseWeights = {};
let currentUsername = '';
let pendingWeightSync = JSON.parse(localStorage.getItem('pendingWeightSync')) || [];
let rejectedDishes = JSON.parse(localStorage.getItem('rejectedDishes')) || [];
let similarUserRecommendations = [];
let similarTagsRemoved = false;
let dishRankingData = [];
let hotDishes = []; // 存储排行榜前三菜品名称
let hotDishClicked = {};
let predictRecommendations = [];

let behaviorData = {
    viewCounts: {},
    viewTimes: {},
    likeCounts: {}
};

// 本地默认菜品数据（兜底用）
const DEFAULT_DISHES = {
    "川菜": [
        { "name": "麻婆豆腐", "score": 4.8, "img": "https://picsum.photos/id/292/400/300", "desc": "经典川菜，麻辣鲜香，豆腐嫩滑", "time": "20分钟", "ingredients": ["豆腐", "牛肉末", "豆瓣酱", "花椒"] },
        { "name": "水煮鱼", "score": 4.7, "img": "https://picsum.photos/id/488/400/300", "desc": "鱼肉鲜嫩，麻辣过瘾，配菜丰富", "time": "30分钟", "ingredients": ["草鱼", "豆芽", "干辣椒", "花椒"] }
    ],
    "粤菜": [
        { "name": "白切鸡", "score": 4.9, "img": "https://picsum.photos/id/674/400/300", "desc": "皮滑肉嫩，原汁原味，蘸料提鲜", "time": "40分钟", "ingredients": ["三黄鸡", "姜葱", "沙姜", "生抽"] },
        { "name": "广东靓汤", "score": 4.6, "img": "https://picsum.photos/id/225/400/300", "desc": "慢火熬制，营养丰富，口感清甜", "time": "120分钟", "ingredients": ["排骨", "玉米", "胡萝卜", "红枣"] }
    ],
    "家常菜": [
        { "name": "番茄炒蛋", "score": 4.5, "img": "https://picsum.photos/id/306/400/300", "desc": "国民家常菜，酸甜可口，老少皆宜", "time": "15分钟", "ingredients": ["番茄", "鸡蛋", "白糖", "盐"] },
        { "name": "清炒时蔬", "score": 4.3, "img": "https://picsum.photos/id/324/400/300", "desc": "清爽少油，保留食材本味", "time": "10分钟", "ingredients": ["青菜", "大蒜", "盐", "食用油"] }
    ]
};

// 页面初始化
document.addEventListener('DOMContentLoaded', function() {
    // 1. 从URL参数获取用户名
    const urlParams = new URLSearchParams(window.location.search);
    const urlUsername = urlParams.get('username');
    if (urlUsername) {
        localStorage.setItem('currentUsername', urlUsername);
    }

    // 2. 从localStorage获取用户名
    currentUsername = localStorage.getItem('currentUsername');
    Object.keys(DEFAULT_DISHES).forEach(tag => {
        baseWeights[tag] = 30;
    });

    // 加载流程优化：核心数据优先，非核心接口可选
    const loadCoreData = async () => {
        try {
            const [weightResult, statsResult] = await Promise.allSettled([
                fetchUserExclusiveWeights(),
                fetchLoginDishStats()
            ]);

            // 处理用户权重结果
            if (weightResult.status === 'rejected') {
                console.warn('获取用户权重失败，使用默认权重:', weightResult.reason);
            }

            // 处理统计数据结果
            if (statsResult.status === 'fulfilled') {
                mergeLoginStatsToLocal();
            } else {
                console.warn('获取统计数据失败，使用本地缓存:', statsResult.reason);
            }

            let dishData;
            try {
                // 修正：先获取Response对象，再手动解析JSON
                const response = await fetchWithTimeout('http://10.20.233.161:5000/static/dishes.json', {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include'
                }, 8000);
                dishData = await response.json(); // 手动解析JSON（之前漏掉这步）
                data = dishData;
                console.log('从后端加载菜品数据成功', data); // 可查看加载的菜品数据
            } catch (error) {
                console.error('后端菜品数据加载失败，使用本地默认数据:', error);
                data = DEFAULT_DISHES; // 兜底：用本地默认菜品数据
                alert('后端菜品数据加载失败，已切换为本地推荐数据');
            }

            // 补全基础权重（适配加载的菜品菜系）
            Object.keys(data).forEach(tag => {
                if (baseWeights[tag] === undefined) {
                    baseWeights[tag] = 30;
                }
            });

            // 并行加载非核心接口（相似用户推荐、标签状态），失败不阻断
            Promise.allSettled([
                fetchSimilarRecommendations().catch(err => console.warn('相似用户推荐加载失败:', err)),
                fetchSimilarTagStatusFromBackend().catch(err => console.warn('标签状态加载失败:', err))
            ]).then(() => {
                // 初始化页面（确保数据已准备）
                initPage();
                generateWeightControls();
                updateWeights(Object.keys(data));
                syncPendingWeight();
            });

        } catch (error) {
            console.error('核心数据加载失败:', error);
            alert(`数据加载失败：${error.message}，请刷新页面重试`);
            // 强制使用本地数据初始化页面
            data = DEFAULT_DISHES;
            initPage();
            generateWeightControls();
            updateWeights(Object.keys(data));
        }
    };
    loadCoreData();
    rejectedDishes = JSON.parse(localStorage.getItem('rejectedDishes')) || [];
    updateRejectedDishesList();
    updateLikedDishesList();
});

function fetchWithTimeout(url, options = {}, timeout = 8000) {
    return Promise.race([
        // 原始fetch，返回Response对象
        fetch(url, { ...options, mode: 'cors', credentials: 'include' }),
        // 超时逻辑
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error('请求超时')), timeout)
        )
    ])
        .then(response => {
            // 只判断HTTP状态码是否成功（200-299），不解析JSON
            if (!response.ok) throw new Error(`HTTP错误: ${response.status}`);
            return response; // 返回原始Response对象，而非解析后的JSON
        });
}

// 从后端获取相似标签状态
function fetchSimilarTagStatusFromBackend() {
    return fetchWithTimeout('http://10.20.233.161:5000/get_user_similar_tag_status', {
        method: 'GET',
        headers: {
            'X-Username': currentUsername || 'guest',
            'Content-Type': 'application/json'
        }
    })
        .then(response => response.json()) // 手动解析JSON
        .then(result => {
            if (result.status === 'success') {
                similarTagsRemoved = result.status_value;
                console.log('从后端获取标签状态：', similarTagsRemoved ? '已移除' : '未移除');
            } else {
                similarTagsRemoved = false;
            }
        });
}

// 获取相似用户推荐菜品
function fetchSimilarRecommendations() {
    return fetchWithTimeout('http://10.20.233.161:5000/get_similar_user_recommendations', {
        method: 'GET',
        headers: {
            'X-Username': currentUsername || 'guest',
            'Content-Type': 'application/json'
        }
    })
        .then(response => response.json()) // 手动解析JSON
        .then(result => {
            if (result.status === 'success' && result.recommended_dishes) {
                similarUserRecommendations = result.recommended_dishes.map(dish => ({
                    ...dish,
                    isSimilarRecommend: true,
                    tag: getDishTag(dish.dish_name)
                }));
                console.log('相似用户推荐菜品加载成功:', similarUserRecommendations);
            }
        });
}

// 根据菜品名称获取菜系标签
function getDishTag(dishName) {
    for (const [tag, dishes] of Object.entries(data)) {
        const found = dishes.some(dish => dish.name === dishName);
        if (found) return tag;
    }
    return '未知菜系';
}

// 获取用户专属权重
function fetchUserExclusiveWeights() {
    return fetchWithTimeout('http://10.20.233.161:5000/get_user_weights', {
        method: 'GET',
        headers: { 'X-Username': currentUsername || 'guest' }
    })
        .then(response => response.json()) // 手动解析JSON
        .then(result => {
            if (result.status === 'success' && result.weights) {
                result.weights.forEach(item => {
                    baseWeights[item.cuisine_tag] = item.weight;
                });
                console.log('用户专属权重加载成功:', baseWeights);
            }
        });
}

// 获取登录统计数据
function fetchLoginDishStats() {
    return fetchWithTimeout('http://10.20.233.161:5000/get_login_dish_stats', {
        method: 'GET',
        headers: { 'X-Username': currentUsername || 'guest' }
    })
        .then(response => response.json()) // 手动解析JSON
        .then(result => {
            if (result.status === 'success' && result.dish_stats) {
                loginDishStats = result.dish_stats;
            }
        });
}

// 合并统计数据到本地
function mergeLoginStatsToLocal() {
    if (loginDishStats.length === 0) return;

    loginDishStats.forEach(stat => {
        const dishName = stat.dish_name;
        if (stat.total_click !== undefined) {
            detailViewCounts[dishName] = stat.total_click;
        }
        if (stat.total_view_time !== undefined) {
            imageViewTimes[dishName] = stat.total_view_time;
        }
    });

    localStorage.setItem('dishDetailViews', JSON.stringify(detailViewCounts));
    localStorage.setItem('imageViewTimes', JSON.stringify(imageViewTimes));
}


// 恢复行为数据
function restoreBehaviorData() {
    const saved = localStorage.getItem('cuisineBehaviorData');
    if (saved) {
        const savedData = JSON.parse(saved);
        behaviorData = {
            viewCounts: savedData.viewCounts || {},
            viewTimes: savedData.viewTimes || {},
            likeCounts: savedData.likeCounts || {}
        };
    }
    lastBehaviorUpdate = Date.now();
}

function saveBehaviorData() {
    localStorage.setItem('cuisineBehaviorData', JSON.stringify(behaviorData));
    lastBehaviorUpdate = Date.now();
}

function initPage() {

    // 显示当前登录用户（未登录则显示游客）
    const userIndicator = document.createElement('div');
    userIndicator.className = 'absolute top-20 right-4 bg-white/90 backdrop-blur-sm px-4 py-2 rounded-full shadow-md text-sm';
    userIndicator.innerHTML = `<i class="fa fa-user mr-1"></i> 当前登录：${currentUsername || '游客'}`;
    document.body.appendChild(userIndicator);

    const searchInput = document.getElementById('search-input');
    const searchButton = document.querySelector('#top-nav button:not(#logout-btn)');
    if (searchInput) {
        searchInput.addEventListener('input', function () {
            const searchTerm = this.value.toLowerCase();
            const recommendationList = document.getElementById('recommendation-list');
            const cards = recommendationList?.querySelectorAll('.card-hover') || [];

            cards.forEach(card => {
                const dishName = card.querySelector('h3')?.textContent.toLowerCase() || '';
                card.style.display = dishName.includes(searchTerm) ? 'block' : 'none';
            });
        });
    }

    if (searchButton) {
        searchButton.addEventListener('click', function () {
            const allSections = document.querySelectorAll('#mainContent section');
            allSections.forEach(section => {
                section.classList.toggle('hidden', section.id !== 'categories');
            });
        });
    }

    const navBar = document.getElementById('floating-nav');
    const navBarHandle = document.getElementById('nav-handle');
    const navBarContent = document.getElementById('nav-content');
    const toggleNavBtn = document.getElementById('toggle-nav');

    updateNavPosition();

    if (navBarHandle) {
        navBarHandle.addEventListener('mousedown', startDrag);
        navBarHandle.addEventListener('touchstart', startDrag, { passive: false });
    }
    document.addEventListener('mousemove', drag);
    document.addEventListener('touchmove', drag, { passive: false });
    document.addEventListener('mouseup', endDrag);
    document.addEventListener('touchend', endDrag);
    if (toggleNavBtn) {
        toggleNavBtn.addEventListener('click', toggleNav);
    }
    window.addEventListener('resize', snapToEdge);

    // 修复：导航链接点击事件（新增async，排行榜先请求数据再渲染）
    const navLinks = document.querySelectorAll('.nav-link');
    navLinks.forEach(link => {
        link.addEventListener('click', async function (e) {
            e.preventDefault();
            const targetId = this.getAttribute('href').substring(1);
            const allSections = document.querySelectorAll('#mainContent section');
            allSections.forEach(section => {
                section.classList.toggle('hidden', section.id !== targetId);
            });
            if (targetId === 'liked-dishes') {
                updateLikedDishesList();
            }
            // 排行榜专属逻辑：先请求数据，再渲染（带加载/错误提示）
            if (targetId === 'dish-ranking') {
                const rankingContainer = document.getElementById('dish-ranking-list');
                // 防止容器不存在导致报错
                if (!rankingContainer) return;

                try {
                    // 显示加载提示
                    rankingContainer.innerHTML = `
                <div class="text-center py-12">
                    <i class="fa fa-spinner fa-spin text-4xl text-primary mb-4"></i>
                    <p class="text-gray-500">正在加载排行榜数据...</p>
                </div>
            `;
                    // 等待后端数据（请求成功才继续）
                    await fetchAllUserDishRanking();
                    // 数据就绪，渲染排行榜
                    renderDishRanking();
                } catch (err) {
                    console.error('排行榜数据加载失败:', err);
                    // 显示错误提示+重试按钮
                    rankingContainer.innerHTML = `
                <div class="text-center py-12">
                    <i class="fa fa-exclamation-circle text-4xl text-red-500 mb-4"></i>
                    <p class="text-gray-500">排行榜数据加载失败</p>
                    <p class="text-gray-400 text-sm mt-2">请检查网络连接或稍后重试</p>
                    <button onclick="fetchAllUserDishRanking().then(renderDishRanking)"
                            class="mt-4 bg-primary/10 hover:bg-primary/20 text-primary px-4 py-2 rounded-lg text-sm font-medium transition-colors">
                        <i class="fa fa-refresh mr-1"></i> 重试加载
                    </button>
                </div>
            `;
                }
            }
        });
    });

    document.addEventListener('click', function(e) {
        const detailBtn = e.target.closest('.view-detail-btn');
        if (detailBtn) {
            e.preventDefault();
            const dishCard = detailBtn.closest('.card-hover');
            const dishName = dishCard?.querySelector('h3')?.textContent || '';
            const dishTag = dishCard?.querySelector('.tag-pill-primary')?.textContent || '';

            if (dishName && dishTag) {
                recordDetailView(dishName);
                showDishDetail(dishName, dishTag);
                updateRecommendationsUI([dishTag]);
            }
        }
    });

    document.addEventListener('click', function(e) {
        if (e.target.closest('.close-detail-btn') || e.target.closest('#detail-modal-overlay')) {
            closeDishDetail();
        }
    });

    window.addEventListener('beforeunload', function() {
        if (currentViewStartTime && currentViewDishName) {
            endImageView(currentViewDishName);
        }
        if (pendingWeightSync.length > 0) {
            syncPendingWeight();
        }
    });

    syncPendingCounts();
    setInterval(syncPendingCounts, 30000);
    setInterval(syncPendingWeight, 10000);

    setTimeout(() => updateRecommendationsUI(), 100);

    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', handleLogout);
    }

    restoreBehaviorData();

    // 新增：页面初始化时自动加载排行榜数据（无需手动点击）
    (async () => {
        try {
            await fetchAllUserDishRanking();
            renderDishRanking();
            // 加载完排行榜后，刷新推荐列表，让热门标签生效
            const weights = {};
            Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
            updateRecommendations([], weights, document.getElementById('recommendation-list'));
        } catch (err) {
            console.warn("初始化加载排行榜失败（不影响主流程）:", err);
        }
    })();

    // 1. 加载历史用户数据并初始化预测算法（完整修改版）
    async function loadHistoryUserData() {
        try {
            // 修复：等待100ms，确保菜品数据和推荐列表已初始化完成（避开其他渲染冲突）
            await new Promise(resolve => setTimeout(resolve, 100));

            // 尝试调用后端接口获取历史用户数据（保留原逻辑）
            let response, result;
            try {
                response = await fetchWithTimeout('http://10.20.233.161:5000/get_all_user_behavior', {
                    method: 'GET',
                    headers: {
                        'X-Username': currentUsername || 'guest',
                        'Content-Type': 'application/json'
                    },
                    credentials: 'include',
                    mode: 'cors'
                });
                result = await response.json();
            } catch (apiError) {
                console.warn('接口请求失败，直接使用测试数据:', apiError);
                result = { status: 'fail', message: '接口请求失败' };
            }

            // 处理接口结果：成功且有数据则用真实数据，否则用测试数据
            let historyUsers = [];
            if (result.status === 'success' && Array.isArray(result.history_users) && result.history_users.length > 0) {
                historyUsers = result.history_users;
                console.log(`✅ 行为预测算法初始化完成，加载真实历史用户数：${historyUsers.length}`);
            } else {
                // 注入测试历史用户数据（3个用户，覆盖所有菜系，确保算法能计算）
                historyUsers = [
                    {
                        username: 'test_user1',
                        behavior: {
                            viewCounts: { '川菜': 25, '粤菜': 12, '家常菜': 18 },
                            likeCounts: { '川菜': 10, '家常菜': 8 },
                            viewTimes: { '川菜': 900, '粤菜': 450, '家常菜': 600 } // 单位：秒
                        }
                    },
                    {
                        username: 'test_user2',
                        behavior: {
                            viewCounts: { '粤菜': 30, '川菜': 8, '家常菜': 15 },
                            likeCounts: { '粤菜': 12, '川菜': 3 },
                            viewTimes: { '粤菜': 1200, '川菜': 300, '家常菜': 400 }
                        }
                    },
                    {
                        username: 'test_user3',
                        behavior: {
                            viewCounts: { '家常菜': 22, '粤菜': 10, '川菜': 14 },
                            likeCounts: { '家常菜': 9, '粤菜': 5 },
                            viewTimes: { '家常菜': 750, '粤菜': 350, '川菜': 500 }
                        }
                    }
                ];
                console.log(`⚠️  接口无有效数据，使用测试历史用户数：${historyUsers.length}`);
            }

            // 初始化预测算法
            window.userBehaviorPredictor.init(historyUsers);
            // 执行行为预测并渲染结果
            executeBehaviorPrediction();

        } catch (error) {
            console.error('❌ 加载历史用户数据/初始化算法失败:', error);
            // 终极降级：强制注入测试数据并执行
            const testHistory = [
                {
                    username: 'fallback_user',
                    behavior: {
                        viewCounts: { '川菜': 15, '粤菜': 10, '家常菜': 12 },
                        likeCounts: { '川菜': 5, '家常菜': 4 },
                        viewTimes: { '川菜': 500, '粤菜': 300, '家常菜': 400 }
                    }
                }
            ];
            window.userBehaviorPredictor.init(testHistory);
            executeBehaviorPrediction();
        }
    }

    // 关键修改：改为async函数，用await获取真实预测结果（解决核心异步问题）
    async function executeBehaviorPrediction() {
        // 先等待排行榜数据加载完成（避免兜底时无数据）
        if (window.dishRankingData?.length === 0) {
            setTimeout(executeBehaviorPrediction, 500); // 等待500ms后重试
            return;
        }

        // 构造目标用户行为（保持原有逻辑不变）
        const targetUserBehavior = Object.keys(behaviorData.viewCounts).length > 0
            ? behaviorData
            : {
                viewCounts: { '川菜': 5, '粤菜': 4, '家常菜': 3 },
                viewTimes: { '川菜': 300, '粤菜': 200, '家常菜': 250 },
                likeCounts: {}
            };

        const targetUser = {
            username: currentUsername || 'guest',
            behavior: targetUserBehavior
        };

        // 关键修改：await异步获取预测结果（原同步调用导致拿到Promise而非数组）
        const predictResults = await window.userBehaviorPredictor.predict(targetUser, data);
        console.log('📊 用户行为预测结果（含标签和置信度）:', predictResults);

        // 关键修改：确保predictRecommendations是真实数组（含isRandomRecommend/confidence字段）
        predictRecommendations = predictResults.filter(item => item.dishName); // 过滤无效数据
        const weights = {};
        Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
        updateRecommendations([], weights, document.getElementById('recommendation-list'));
    }

    // 启动加载历史用户数据（异步执行，不阻塞主流程）
    loadHistoryUserData();

    // ========== 新增：右键菜单相关逻辑 ==========
    // 右键菜单按钮点击事件
    const dislikeMenuBtn = document.getElementById('dislike-menu-btn');
    if (dislikeMenuBtn) {
        dislikeMenuBtn.addEventListener('click', function() {
            const menu = document.getElementById('dislike-menu');
            const dishName = menu.dataset.dishName;
            const dishTag = menu.dataset.dishTag;
            if (dishName && dishTag) {
                rejectDish(dishName, dishTag);
            }
            hideContextMenu();
        });
    }

    // 全局点击隐藏右键菜单
    document.addEventListener('click', hideContextMenu);
    document.addEventListener('contextmenu', function(e) {
        // 非菜品卡片的右键菜单默认隐藏
        if (!e.target.closest('.card-hover')) {
            hideContextMenu();
        }
    });
}

// 登出处理
function handleLogout() {
    localStorage.removeItem('currentUsername');
    localStorage.removeItem('cuisineBehaviorData');
    localStorage.removeItem('dishDetailViews');
    localStorage.removeItem('imageViewTimes');
    localStorage.removeItem('pendingDishViews');
    localStorage.removeItem('pendingWeightSync');

    fetch('http://10.20.233.161:5000/api/logout', {
        method: 'POST',
        headers: { 'X-Username': currentUsername || 'guest' },
        credentials: 'include',
        mode: 'cors'
    }).then(() => {
        window.location.href = '/';
    }).catch(() => {
        window.location.href = '/';
    });
}

// 生成权重控制滑块（修复：滑块修改基础权重）
function generateWeightControls() {
    const container = document.getElementById('weights-container');
    if (!container) return;

    container.innerHTML = '';
    container.className = 'flex flex-row flex-wrap justify-center gap-8 px-4 py-6';

    Object.keys(data).forEach(tag => {
        const behaviorWeights = calculateBehaviorWeights();
        const finalWeight = baseWeights[tag] + (behaviorWeights[tag] || 0);

        const controlEl = document.createElement('div');
        controlEl.className = 'weight-control flex flex-col items-center min-w-[120px]';
        controlEl.innerHTML = `
    <label class="weight-label mb-3 block text-sm font-medium text-center" data-label="${tag}">
        ${tag}：${finalWeight.toFixed(0)}%（基础: ${baseWeights[tag]}%）
    </label>
    <input type="range"
           class="custom-slider w-[120px]"
           data-tag="${tag}"
           min="0"
           max="100"
           step="1"
           value="${baseWeights[tag]}">
`;
        container.appendChild(controlEl);
    });

    document.querySelectorAll('.custom-slider').forEach(slider => {
        let syncTimeout;
        slider.addEventListener('input', function () {
            const targetTag = this.getAttribute('data-tag');
            const newBaseWeight = parseFloat(this.value);
            baseWeights[targetTag] = newBaseWeight; // 修改基础权重

            // 计算最终权重（基础+行为）
            const behaviorWeights = calculateBehaviorWeights();
            const finalWeight = baseWeights[targetTag] + (behaviorWeights[targetTag] || 0);

            // 更新标签显示
            const targetLabel = document.querySelector(`[data-label="${targetTag}"]`);
            if (targetLabel) {
                targetLabel.textContent = `${targetTag}：${finalWeight.toFixed(0)}%（基础: ${newBaseWeight.toFixed(0)}%）`;
            }

            // 同步基础权重到后端
            clearTimeout(syncTimeout);
            syncTimeout = setTimeout(() => {
                syncWeightToDB(targetTag, newBaseWeight) // 同步基础权重
                    .then(() => {
                        console.log(`基础权重已同步到服务器: ${targetTag}=${newBaseWeight}%`);
                        if (targetLabel) {
                            targetLabel.classList.add('text-green-600');
                            setTimeout(() => targetLabel.classList.remove('text-green-600'), 1000);
                        }
                    })
                    .catch(error => {
                        console.error(`基础权重同步失败(${targetTag})`, error);
                        pendingWeightSync.push({
                            username: currentUsername || 'guest',
                            cuisine: targetTag,
                            weight: newBaseWeight,
                            timestamp: Date.now(),
                            is_base_weight: true // 标记为基础权重
                        });
                        localStorage.setItem('pendingWeightSync', JSON.stringify(pendingWeightSync));
                        if (targetLabel) {
                            targetLabel.classList.add('text-red-600');
                            setTimeout(() => targetLabel.classList.remove('text-red-600'), 1000);
                        }
                    });
            }, 300);

            updateWeights([targetTag]); // 更新UI
        });
    });
}

// 同步权重到数据库
function syncWeightToDB(cuisine, weight) {
    if (!cuisine || isNaN(weight) || weight < 0 || weight > 100) {
        return Promise.reject(new Error('无效的权重数据'));
    }

    const payload = {
        username: currentUsername || 'guest',
        cuisine_tag: cuisine,
        new_weight: Math.round(weight)
    };

    console.log('发送权重同步请求:', payload);

    return fetch('http://10.20.233.161:5000/update_cuisine_weight', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify(payload),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) {
                return response.text().then(text => {
                    throw new Error(`同步失败: ${text} (状态码: ${response.status})`);
                });
            }
            return response.json();
        })
        .then(result => {
            if (result.status !== 'success') {
                throw new Error(`服务器返回错误: ${result.message || '未知错误'}`);
            }
            pendingWeightSync = pendingWeightSync.filter(item =>
                !(item.username === (currentUsername || 'guest') && item.cuisine === cuisine)
            );
            localStorage.setItem('pendingWeightSync', JSON.stringify(pendingWeightSync));
            return result;
        });
}

// 同步最终权重到数据库（覆盖旧权值）
function syncFinalWeightToDB(category, finalWeight) {
    if (!category || isNaN(finalWeight) || finalWeight < 0 || finalWeight > 100) {
        return Promise.reject(new Error('无效的最终权重数据'));
    }

    const payload = {
        username: currentUsername || 'guest',
        cuisine_tag: category,
        new_weight: Math.round(finalWeight)
    };

    return fetch('http://10.20.233.161:5000/update_cuisine_weight', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify(payload),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) {
                return response.text().then(text => {
                    throw new Error(`同步最终权重失败: ${text} (状态码: ${response.status})`);
                });
            }
            return response.json();
        })
        .then(result => {
            if (result.status !== 'success') {
                throw new Error(`服务器拒绝更新: ${result.message || '未知错误'}`);
            }
            return result;
        })
        .catch(error => {
            console.error(`最终权重同步失败(${category})`, error);
            pendingWeightSync.push({
                username: currentUsername || 'guest',
                cuisine: category,
                weight: finalWeight,
                timestamp: Date.now(),
                is_final_weight: true
            });
            localStorage.setItem('pendingWeightSync', JSON.stringify(pendingWeightSync));
            throw error;
        });
}

// 同步待处理权重
function syncPendingWeight() {
    if (pendingWeightSync.length === 0) {
        console.log('没有待同步的权重数据');
        return Promise.resolve();
    }

    const userWeights = pendingWeightSync.filter(item => item.username === (currentUsername || 'guest'));
    if (userWeights.length === 0) {
        console.log('没有当前用户的待同步权重数据');
        return Promise.resolve();
    }

    const formattedWeights = userWeights.map(item => ({
        username: currentUsername || 'guest',
        cuisine_tag: item.cuisine,
        new_weight: Math.round(item.weight),
        is_final_weight: item.is_final_weight || false
    }));

    console.log('批量同步待处理权重:', formattedWeights);

    return fetch('http://10.20.233.161:5000/batch_save_weights', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify({ weights: formattedWeights }),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) {
                return response.text().then(text => {
                    throw new Error(`批量同步失败: ${text}`);
                });
            }
            return response.json();
        })
        .then(result => {
            if (result.status !== 'success') {
                throw new Error(`批量同步失败: ${result.message}`);
            }
            pendingWeightSync = pendingWeightSync.filter(item => item.username !== (currentUsername || 'guest'));
            localStorage.setItem('pendingWeightSync', JSON.stringify(pendingWeightSync));
            return result;
        })
        .catch(error => {
            console.error('批量同步失败', error);
            throw error;
        });
}

// 记录用户行为
function recordUserBehavior(categoryTag, action, value = 1) {
    switch(action) {
        case 'view':
            behaviorData.viewCounts[categoryTag] = (behaviorData.viewCounts[categoryTag] || 0) + value;
            break;
        case 'like':
            behaviorData.likeCounts[categoryTag] = (behaviorData.likeCounts[categoryTag] || 0) + value;
            break;
        case 'viewTime':
            behaviorData.viewTimes[categoryTag] = (behaviorData.viewTimes[categoryTag] || 0) + value;
            break;
    }

    saveBehaviorData();
    updateWeightsBasedOnBehavior([categoryTag]);
}
// 计算行为权重
function calculateBehaviorWeights() {
    const weights = {};
    const categories = Object.keys(data);

    const actionWeights = {
        view: 2,
        viewTime: 0.1,
        like: 5
    };

    categories.forEach(tag => {
        const viewCount = behaviorData.viewCounts[tag] || 0;
        const viewTime = behaviorData.viewTimes[tag] || 0;
        const likeCount = behaviorData.likeCounts[tag] || 0;

        const behaviorScore =
            viewCount * actionWeights.view +
            viewTime * actionWeights.viewTime +
            likeCount * actionWeights.like;

        weights[tag] = Math.min(20, behaviorScore); // 行为权重上限20
    });

    return weights;
}

function updateWeightsBasedOnBehavior(targetTags) {
    const updateTags = targetTags || Object.keys(data);
    const behaviorWeights = calculateBehaviorWeights();
    const finalWeights = {};

    Object.keys(data).forEach(tag => {
        let finalWeight = baseWeights[tag] + (behaviorWeights[tag] || 0);
        finalWeight = Math.min(100, Math.max(5, finalWeight));
        finalWeights[tag] = finalWeight;
    });

    updateWeights(updateTags);

    updateTags.forEach(tag => {
        syncFinalWeightToDB(tag, finalWeights[tag]);
    });
}
// 更新推荐UI
function updateRecommendationsUI(targetTags = []) {
    const recommendationList = document.getElementById('recommendation-list');
    const likedDishesList = document.getElementById('liked-dishes-list');

    updateHotTagsInList(recommendationList);
    updateHotTagsInList(likedDishesList);

    if (targetTags.length > 0) {
        const weights = {};
        Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
        updateRecommendations(targetTags, weights, recommendationList);
    }
}

// 更新热门标签（适配新逻辑，兼容预测卡片）
function updateHotTagsInList(listElement) {
    if (!listElement) return;

    const cards = listElement.querySelectorAll('.card-hover');
    cards.forEach(card => {
        const dishName = card.querySelector('h3').textContent;
        const existingHotTag = card.querySelector('.hot-tag');

        // 新逻辑：判断是否是排行榜前三且未点击
        const isHot = hotDishes.includes(dishName);
        const showHotTag = isHot && !hotDishClicked[dishName];

        if (showHotTag && !existingHotTag) {
            const tagContainer = card.querySelector('.absolute.top-3.right-3.flex.space-x-2');
            const newHotTag = document.createElement('span');
            newHotTag.className = 'hot-tag tag-pill bg-red-500 text-white animate-pulse';
            newHotTag.innerHTML = '<i class="fa fa-fire mr-1"></i> 热门推荐';
            // 核心修改：插入到标签容器最开头，确保在预测标签之前
            tagContainer.insertBefore(newHotTag, tagContainer.firstChild);
        } else if (!showHotTag && existingHotTag) {
            existingHotTag.remove();
        }
    });
}

// 导航拖动函数
function startDrag(e) {
    e.preventDefault();
    isDragging = true;

    const navBar = document.getElementById('floating-nav');
    const rect = navBar.getBoundingClientRect();

    if (e.type === 'mousedown') {
        offsetX = e.clientX - rect.left;
        offsetY = e.clientY - rect.top;
    } else {
        offsetX = e.touches[0].clientX - rect.left;
        offsetY = e.touches[0].clientY - rect.top;
    }

    navBar.classList.add('dragging');
}

function drag(e) {
    if (!isDragging) return;
    e.preventDefault();

    const navBar = document.getElementById('floating-nav');
    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;
    const navWidth = navBar.offsetWidth;
    const navHeight = navBar.offsetHeight;

    if (e.type === 'mousemove') {
        currentX = Math.max(0, Math.min(e.clientX - offsetX, windowWidth - navWidth));
        currentY = Math.max(0, Math.min(e.clientY - offsetY, windowHeight - navHeight));
    } else {
        currentX = Math.max(0, Math.min(e.touches[0].clientX - offsetX, windowWidth - navWidth));
        currentY = Math.max(0, Math.min(e.touches[0].clientY - offsetY, windowHeight - navHeight));
    }

    updateNavPosition();
}

function endDrag() {
    if (!isDragging) return;

    isDragging = false;
    const navBar = document.getElementById('floating-nav');
    navBar.classList.remove('dragging');
    snapToEdge();
}

function snapToEdge() {
    const navBar = document.getElementById('floating-nav');
    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;
    const navWidth = navBar.offsetWidth;
    const navHeight = navBar.offsetHeight;

    const distances = {
        left: currentX,
        right: windowWidth - currentX - navWidth,
        top: currentY,
        bottom: windowHeight - currentY - navHeight
    };

    const closestEdge = Object.keys(distances).reduce((a, b) => distances[a] < distances[b] ? a : b);

    switch (closestEdge) {
        case 'left': currentX = 0; break;
        case 'right': currentX = windowWidth - navWidth; break;
        case 'top': currentY = 0; break;
        case 'bottom': currentY = windowHeight - navHeight; break;
    }

    updateNavPosition();
}

function updateNavPosition() {
    const navBar = document.getElementById('floating-nav');
    navBar.style.transform = `translate(${currentX}px, ${currentY}px)`;
}

function toggleNav() {
    navBarOpen = !navBarOpen;
    const navBar = document.getElementById('floating-nav');
    const navContent = document.getElementById('nav-content');
    const toggleBtn = document.getElementById('toggle-nav');

    if (navBarOpen) {
        navBar.classList.remove('collapsed');
        navContent.classList.remove('hidden');
        toggleBtn.innerHTML = '<i class="fa fa-chevron-left"></i>';
    } else {
        navBar.classList.add('collapsed');
        navContent.classList.add('hidden');
        toggleBtn.innerHTML = '<i class="fa fa-chevron-right"></i>';
    }
}

// 更新权重（修复：分离基础权重和行为权重）
function updateWeights(selectedTags) {
    const behaviorWeights = calculateBehaviorWeights(); // 实时计算行为权重
    const weightSliders = document.querySelectorAll('.custom-slider');
    const weightLabels = document.querySelectorAll('.weight-label');
    const radarChartCtx = document.getElementById('radar-chart').getContext('2d');
    const recommendationList = document.getElementById('recommendation-list');

    // 计算最终权重（基础+行为）
    const finalWeights = {};
    Object.keys(data).forEach(tag => {
        let finalWeight = baseWeights[tag] + (behaviorWeights[tag] || 0);
        finalWeight = Math.min(100, Math.max(5, finalWeight)); // 保留权重保底
        finalWeights[tag] = finalWeight;
    });

    // 更新滑块（值对应基础权重，显示最终权重）
    weightSliders.forEach(slider => {
        const tag = slider.getAttribute('data-tag');
        if (selectedTags.includes(tag) || selectedTags.length === 0) {
            slider.disabled = false;
            slider.value = baseWeights[tag]; // 滑块值 = 基础权重
            const label = document.querySelector(`[data-label="${tag}"]`);
            if (label) {
                label.textContent = `${tag}：${finalWeights[tag].toFixed(0)}%`; // 显示最终权重
            }
        }
    });

    // 更新雷达图（显示最终权重）
    if (window.radarChart) window.radarChart.destroy();
    window.radarChart = new Chart(radarChartCtx, {
        type: 'radar',
        data: {
            labels: Object.keys(data),
            datasets: [{
                label: '菜系权重（基础+行为）',
                data: Object.values(finalWeights),
                backgroundColor: 'rgba(255, 107, 53, 0.2)',
                borderColor: 'rgba(255, 107, 53, 1)',
                borderWidth: 2,
                pointBackgroundColor: 'rgba(255, 107, 53, 1)',
                pointBorderColor: '#fff',
                pointRadius: 4,
                pointHoverRadius: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: true,
            aspectRatio: 1.2,
            scales: {
                r: {
                    beginAtZero: true,
                    max: 100,
                    min: 0,
                    ticks: {
                        stepSize: 20,
                        display: true,
                        font: { size: 10 }
                    },
                    angleLines: {
                        display: true,
                        color: 'rgba(0, 0, 0, 0.1)',
                        borderWidth: 1
                    },
                    grid: {
                        display: true,
                        color: 'rgba(0, 0, 0, 0.1)',
                        borderWidth: 1
                    },
                    pointLabels: {
                        font: { size: 12, weight: '500' },
                        padding: 15
                    }
                }
            },
            elements: {
                line: {
                    tension: 0.1
                }
            },
            plugins: {
                legend: {
                    position: 'top',
                    labels: {
                        font: { size: 12 }
                    }
                },
                tooltip: {
                    callbacks: {
                        label: function(context) {
                            const tag = Object.keys(data)[context.dataIndex];
                            return `${context.dataset.label}: ${context.raw}% (基础: ${baseWeights[tag]}% + 行为: ${(behaviorWeights[tag] || 0).toFixed(1)}%)`;
                        }
                    }
                }
            }
        }
    });

    // 更新推荐列表（使用最终权重）
    updateRecommendations(selectedTags, finalWeights, recommendationList);

}

function updateRecommendations(selectedTags, weights, recommendationList) {
    // 1. 生成普通推荐菜品（过滤已拒绝+已喜欢菜品）
    let normalRecommendations = [];
    Object.keys(data).forEach(tag => {
        data[tag].forEach(dish => {
            // 过滤已拒绝和已喜欢的菜品
            if (rejectedDishes.includes(dish.name) || likedDishes.some(liked => liked.name === dish.name)) return;

            const score = dish.score * (weights[tag] / 100);
            normalRecommendations.push({
                ...dish,
                score,
                tag,
                isSimilarRecommend: false,
                isPredictRecommend: false,
                isRandomRecommend: false,
                confidence: 0
            });
        });
    });

    // 2. 合并预测推荐结果（过滤已拒绝+已喜欢菜品）
    if (Array.isArray(predictRecommendations) && predictRecommendations.length > 0) {
        predictRecommendations.forEach(item => {
            if (rejectedDishes.includes(item.dishName) || likedDishes.some(liked => liked.name === item.dishName)) return;

            const dishTag = item.tag || '热门菜系';
            const score = (item.score || 5) * (weights[dishTag] / 100) || 99;
            normalRecommendations.push({
                name: item.dishName || `智能推荐${Math.random().toString(36).substr(2, 4)}`,
                img: item.img || `https://picsum.photos/400/300?food=${item.dishName}`,
                desc: item.desc || '算法预测推荐菜品',
                score: score,
                tag: dishTag,
                time: item.time || '30分钟',
                ingredients: item.ingredients || ['优质食材'],
                isSimilarRecommend: false,
                isPredictRecommend: true,
                isRandomRecommend: item.isRandomRecommend || false,
                predictBehavior: item.predictBehavior || 'view',
                confidence: item.confidence || 0.85
            });
        });
    }

    // 3. 合并相似用户推荐（过滤已拒绝+已喜欢菜品）
    const dishMap = new Map();
    normalRecommendations.forEach(dish => {
        dishMap.set(dish.name, dish);
    });
    similarUserRecommendations.forEach(recommendDish => {
        if (rejectedDishes.includes(recommendDish.dish_name) || likedDishes.some(liked => liked.name === recommendDish.dish_name)) return;

        const tagWeight = weights[recommendDish.tag] || 30;
        const dishFromData = data[recommendDish.tag]?.find(d => d.name === recommendDish.dish_name);
        const score = dishFromData? (dishFromData.score * (tagWeight / 100)) : 99;
        dishMap.set(recommendDish.dish_name, {
            ...dishFromData,
            ...recommendDish,
            name: recommendDish.dish_name,
            score,
            img: dishFromData?.img || `https://picsum.photos/400/300?food=${recommendDish.dish_name}`,
            desc: dishFromData?.desc || `相似用户热门推荐菜品，累计点击${recommendDish.total_click || 0}次`,
            time: dishFromData?.time || '30分钟',
            ingredients: dishFromData?.ingredients || ['优质食材'],
            isSimilarRecommend: !similarTagsRemoved,
            isPredictRecommend: false,
            isRandomRecommend: false,
            confidence: 0
        });
    });

    // 4. 排序逻辑
    const finalRecommendations = Array.from(dishMap.values()).sort((a, b) => {
        const aIsHot = hotDishes.includes(a.name);
        const bIsHot = hotDishes.includes(b.name);
        if (aIsHot && !bIsHot) return -1;
        if (!aIsHot && bIsHot) return 1;

        const aIsPredict = a.isPredictRecommend;
        const bIsPredict = b.isPredictRecommend;
        if (aIsPredict && !bIsPredict) return -1;
        if (!aIsPredict && bIsPredict) return 1;

        if (!similarTagsRemoved && a.isSimilarRecommend && !b.isSimilarRecommend) return -1;
        if (!similarTagsRemoved && !a.isSimilarRecommend && b.isSimilarRecommend) return 1;

        return b.score - a.score;
    });

    // 5. 渲染列表
    recommendationList.innerHTML = '';
    if (finalRecommendations.length === 0) {
        recommendationList.innerHTML = `
            <div class="col-span-full text-center py-12">
                <i class="fa fa-cutlery text-4xl text-gray-300 mb-4"></i>
                <p class="text-gray-500">暂无更多推荐菜品</p>
                <p class="text-gray-400 text-sm mt-2">已浏览/喜欢所有推荐内容</p>
            </div>
        `;
        return;
    }

    finalRecommendations.forEach(dish => {
        const isLiked = likedDishes.some(likedDish => likedDish.name === dish.name);
        const heartIcon = isLiked? '<i class="fa fa-heart"></i>' : '<i class="fa fa-heart-o"></i>';
        const viewCount = detailViewCounts[dish.name] || 0;
        const totalViewTime = imageViewTimes[dish.name] || 0;
        const formattedTime = formatDuration(totalViewTime);

        const isHot = hotDishes.includes(dish.name);
        const showHotTag = isHot && !hotDishClicked[dish.name];
        const hotTag = showHotTag ?
            '<span class="hot-tag tag-pill bg-red-500 text-white animate-pulse"><i class="fa fa-fire mr-1"></i> 热门推荐</span>' : '';

        const similarTag = dish.isSimilarRecommend ?
            '<span class="similar-tag tag-pill bg-blue-500 text-white animate-pulse"><i class="fa fa-users mr-1"></i> 相似用户推荐</span>' : '';

        const predictTag = dish.isPredictRecommend ? (
            dish.predictBehavior === 'like'
                ? '<span class="tag-pill bg-pink-500 text-white font-medium"><i class="fa fa-heart mr-1"></i> 预测喜欢</span>'
                : '<span class="tag-pill bg-blue-500 text-white font-medium"><i class="fa fa-eye mr-1"></i> 预测浏览</span>'
        ) : '';

        const randomTag = dish.isRandomRecommend ?
            '<span class="tag-pill bg-orange-500 text-white font-medium"><i class="fa fa-random mr-1"></i> 随机推荐</span>' : '';

        const confidenceTag = dish.isPredictRecommend || dish.isRandomRecommend ?
            `<span class="tag-pill bg-green-100 text-green-700 flex items-center font-medium">
                <i class="fa fa-check-circle mr-1"></i> 置信度${(dish.confidence * 100).toFixed(0)}%
            </span>` : '';

        const cardClass = dish.isPredictRecommend ?
            'card-hover bg-white rounded-xl overflow-hidden shadow-md mb-8 border-2 border-primary/50' :
            'card-hover bg-white rounded-xl overflow-hidden shadow-md mb-8';

        const card = document.createElement('div');
        card.className = cardClass;
        card.innerHTML = `
            <div class="relative h-56 overflow-hidden">
                <img src="${dish.img}" alt="${dish.name}" class="w-full h-full object-cover transition-transform duration-500 hover:scale-110"
                     onerror="this.src='https://picsum.photos/400/300?grayscale'">
                <div class="absolute top-3 right-3 flex space-x-2 flex-wrap">
              
                    ${hotTag}
                    ${randomTag}
                    ${predictTag}
                    ${similarTag}
                    <span class="tag-pill tag-pill-primary">${dish.tag || '未知菜系'}</span>
                    ${confidenceTag}
                    <span class="tag-pill bg-gray-100 text-gray-700 flex items-center">
                        <i class="fa fa-eye mr-1"></i> ${viewCount}次
                    </span>
                    <span class="tag-pill bg-purple-100 text-purple-700 flex items-center">
                        <i class="fa fa-clock-o mr-1"></i> ${formattedTime}
                    </span>
                </div>
            </div>
            <div class="p-5">
                <div class="flex items-center mb-3">
                    <span class="text-yellow-400 flex items-center mr-3">
                        ${getStarIcons(dish.score)}
                        <span class="ml-1 text-gray-600 text-sm">${dish.score.toFixed(1)}</span>
                    </span>
                    <span class="text-gray-500 text-sm flex items-center">
                        <i class="fa fa-clock-o mr-1"></i> ${dish.time}
                    </span>
                </div>
                <h3 class="text-xl font-semibold mb-2">${dish.name}</h3>
                <p class="text-gray-600 text-sm mb-4 line-clamp-2">${dish.desc}</p>
                <div class="flex justify-between items-center">
                    <button class="view-detail-btn bg-primary/10 hover:bg-primary/20 text-primary px-4 py-2 rounded-lg text-sm font-medium transition-colors">
                        查看详情
                    </button>
                    <div class="flex gap-4 items-center">
                        <!-- 移除底部的不感兴趣按钮 -->
                        <button class="text-gray-400 hover:text-primary transition-colors" onclick="toggleLike(event, '${dish.name.replace(/'/g, "\\'")}')">
                            ${heartIcon}
                        </button>
                    </div>
                </div>
            </div>
        `;

        // 添加右键菜单事件
        card.addEventListener('contextmenu', function(e) {
            e.preventDefault();
            showContextMenu(e, dish.name, dish.tag);
        });

        recommendationList.appendChild(card);
    });
}

// 格式化时长
function formatDuration(seconds) {
    if (seconds < 60) {
        return `${Math.round(seconds)}秒`;
    } else if (seconds < 3600) {
        const minutes = Math.floor(seconds / 60);
        const secs = Math.round(seconds % 60);
        return `${minutes}分${secs > 0 ? secs + '秒' : ''}`;
    } else {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        return `${hours}时${minutes > 0 ? minutes + '分' : ''}`;
    }
}

// 生成星级图标
function getStarIcons(score) {
    let stars = '';
    const fullStars = Math.floor(score);
    const halfStar = score - fullStars >= 0.5;

    for (let i = 0; i < fullStars; i++) stars += '<i class="fa fa-star"></i>';
    if (halfStar) stars += '<i class="fa fa-star-half-o"></i>';
    const emptyStars = 5 - Math.ceil(score);
    for (let i = 0; i < emptyStars; i++) stars += '<i class="fa fa-star-o"></i>';

    return stars;
}

// 切换喜欢状态（确保行为权重正确增减）
function toggleLike(event, dishName) {
    event.stopPropagation(); // 阻止事件冒泡

    let targetDish = null;
    let dishTag = '';
    // 遍历数据找到菜品完整信息
    Object.entries(data).some(([category, dishes]) => {
        const foundDish = dishes.find(d => d.name === dishName);
        if (foundDish) {
            targetDish = { ...foundDish };
            dishTag = category;
            return true;
        }
        return false;
    });

    if (!targetDish || !dishTag) return;

    // 切换喜欢状态
    const likedIndex = likedDishes.findIndex(d => d.name === dishName);
    const isAddingLike = likedIndex === -1;

    if (isAddingLike) {
        likedDishes.push(targetDish); // 添加到我的喜欢
        recordUserBehavior(dishTag, 'like', 1); // 增加like行为权重
    } else {
        likedDishes.splice(likedIndex, 1); // 取消喜欢
        recordUserBehavior(dishTag, 'like', -1); // 减少like行为权重
    }

    // 即时更新按钮UI
    const triggerBtn = event.currentTarget;
    if (triggerBtn) {
        const isLiked = isAddingLike;
        if (triggerBtn.querySelector('.fa-heart') || triggerBtn.querySelector('.fa-heart-o')) {
            triggerBtn.innerHTML = isLiked ? '<i class="fa fa-heart"></i>' : '<i class="fa fa-heart-o"></i>';
            triggerBtn.classList.toggle('text-primary', isLiked);
            triggerBtn.classList.toggle('text-gray-400', !isLiked);
            triggerBtn.classList.toggle('text-red-500', !isLiked && triggerBtn.closest('#liked-dishes-list'));
        } else if (triggerBtn.innerHTML.includes('取消喜欢') || triggerBtn.innerHTML.includes('加入喜欢')) {
            triggerBtn.innerHTML = isLiked
                ? '<i class="fa fa-heart mr-2"></i> 取消喜欢'
                : '<i class="fa fa-heart-o mr-2"></i> 加入喜欢';
        }
    }

    // 持久化+刷新列表
    localStorage.setItem('likedDishes', JSON.stringify(likedDishes));
    updateLikedDishesList(); // 刷新我的喜欢列表
    updateWeightsBasedOnBehavior([dishTag]); // 重新计算行为权重

    // 刷新推荐列表（排除已喜欢菜品）
    const behaviorWeights = calculateBehaviorWeights();
    const finalWeights = {};
    Object.keys(data).forEach(tag => {
        finalWeights[tag] = baseWeights[tag] + (behaviorWeights[tag] || 0);
    });
    updateRecommendations([], finalWeights, document.getElementById('recommendation-list'));
}

function updateLikedDishesList() {
    const likedList = document.getElementById('liked-dishes-list');
    if (!likedList) return;

    likedList.innerHTML = '';

    // 空列表提示
    if (likedDishes.length === 0) {
        likedList.innerHTML = `
            <div class="text-center py-12">
                <i class="fa fa-heart-o text-4xl text-gray-300 mb-4"></i>
                <p class="text-gray-500">你还没有喜欢的菜品</p>
                <p class="text-gray-400 text-sm mt-2">在推荐列表中点击❤️添加喜欢的菜品</p>
            </div>
        `;
        return;
    }

    // 渲染已喜欢菜品
    likedDishes.forEach(dish => {
        const dishImg = dish.img || `https://picsum.photos/400/300?food=${encodeURIComponent(dish.name)}`;
        const fallbackImg = 'https://picsum.photos/400/300?grayscale'; // 兜底图片
        const dishDesc = dish.desc || '暂无菜品描述';
        const dishScore = dish.score || 4.0;
        const dishTime = dish.time || '30分钟';
        const dishTag = dish.tag || '未知菜系';

        const card = document.createElement('div');
        card.className = 'card-hover bg-white rounded-xl overflow-hidden shadow-md mb-8';
        card.innerHTML = `
            <div class="relative h-56 overflow-hidden">
                <img src="${dishImg}" alt="${dish.name}" class="w-full h-full object-cover transition-transform duration-500 hover:scale-110"
                     onerror="this.src='${fallbackImg}';this.onerror=null;"> <!-- 图片加载失败兜底 -->
                <div class="absolute top-3 right-3 flex space-x-2">
                    <span class="tag-pill tag-pill-primary">${dishTag}</span>
                </div>
            </div>
            <div class="p-5">
                <div class="flex items-center mb-3">
                    <span class="text-yellow-400 flex items-center mr-3">
                        ${getStarIcons(dishScore)}
                        <span class="ml-1 text-gray-600 text-sm">${dishScore.toFixed(1)}</span>
                    </span>
                    <span class="text-gray-500 text-sm flex items-center">
                        <i class="fa fa-clock-o mr-1"></i> ${dishTime}
                    </span>
                </div>
                <h3 class="text-xl font-semibold mb-2">${dish.name}</h3>
                <p class="text-gray-600 text-sm mb-4 line-clamp-2">${dishDesc}</p>
                <div class="flex justify-between items-center">
                    <button class="view-detail-btn bg-primary/10 hover:bg-primary/20 text-primary px-4 py-2 rounded-lg text-sm font-medium transition-colors">
                        查看详情
                    </button>
                    <button class="text-primary hover:text-red-500 transition-colors" onclick="toggleLike(event, '${dish.name.replace(/'/g, "\\'")}')">
                        <i class="fa fa-heart"></i>
                    </button>
                </div>
            </div>
        `;

        // 添加右键菜单事件
        card.addEventListener('contextmenu', function(e) {
            e.preventDefault();
            showContextMenu(e, dish.name, dishTag);
        });

        likedList.appendChild(card);
    });
}

function recordDetailView(dishName) {
    let dishTag = '';
    Object.entries(data).some(([category, dishes]) => {
        const found = dishes.some(d => d.name === dishName);
        if (found) {
            dishTag = category;
            return true;
        }
        return false;
    });

    // 核心修改：标记热门菜品已点击（点击后标签消失，状态持久化）
    if (hotDishes.includes(dishName)) {
        hotDishClicked[dishName] = true;
        console.log(`热门菜品[${dishName}]已点击，后续隐藏热门标签`);
    }

    // 移除相似用户推荐标签（原有逻辑，保持不变）
    if (!similarTagsRemoved) {
        similarTagsRemoved = true;
        fetch('http://10.20.233.161:5000/update_user_similar_tag_status', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Username': currentUsername || 'guest'
            },
            body: JSON.stringify({ status: similarTagsRemoved }),
            credentials: 'include',
            mode: 'cors'
        })
            .then(response => response.json())
            .then(result => console.log('标签状态同步到后端成功：', result))
            .catch(error => console.error('标签状态同步失败：', error));

        similarUserRecommendations.forEach(dish => {
            dish.isSimilarRecommend = false;
        });
        Object.values(data).forEach(category => {
            category.forEach(dish => {
                if (dish.isSimilarRecommend) {
                    dish.isSimilarRecommend = false;
                }
            });
        });
        likedDishes.forEach(dish => {
            if (dish.isSimilarRecommend) {
                dish.isSimilarRecommend = false;
            }
        });
        console.log('已移除所有相似用户推荐标签');
    }

    // 原有业务逻辑（保持不变）
    if (dishTag) {
        recordUserBehavior(dishTag, 'view', 1);
        updateWeightsBasedOnBehavior([dishTag]);
    }
    if (!detailViewCounts[dishName]) {
        detailViewCounts[dishName] = 0;
    }
    detailViewCounts[dishName]++;
    localStorage.setItem('dishDetailViews', JSON.stringify(detailViewCounts));

    const viewData = { dish_name: dishName };
    sendViewCountToBackend(viewData)
        .catch(error => {
            console.error('发送查看次数失败:', error);
            pendingSyncCounts.push(viewData);
            localStorage.setItem('pendingDishViews', JSON.stringify(pendingSyncCounts));
        });

    // 核心修改：刷新列表，让热门标签实时消失
    const weights = {};
    Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
    updateRecommendations([dishTag], weights, document.getElementById('recommendation-list'));
    updateLikedDishesList();
}

// 开始图片查看计时
function startImageView(dishName) {
    if (currentViewStartTime && currentViewDishName && currentViewDishName !== dishName) {
        endImageView(currentViewDishName);
    }

    currentViewStartTime = new Date().getTime();
    currentViewDishName = dishName;
}

// 结束图片查看计时
function endImageView(dishName) {
    if (!currentViewStartTime || currentViewDishName !== dishName) return;

    const endTime = new Date().getTime();
    const durationSeconds = (endTime - currentViewStartTime) / 1000;

    let dishTag = '';
    Object.entries(data).some(([category, dishes]) => {
        const found = dishes.some(d => d.name === dishName);
        if (found) {
            dishTag = category;
            return true;
        }
        return false;
    });

    if (dishTag) {
        recordUserBehavior(dishTag, 'viewTime', durationSeconds);
        updateWeightsBasedOnBehavior([dishTag]);
    }

    if (!imageViewTimes[dishName]) {
        imageViewTimes[dishName] = 0;
    }
    imageViewTimes[dishName] += durationSeconds;

    localStorage.setItem('imageViewTimes', JSON.stringify(imageViewTimes));

    const timeData = {
        dish_name: dishName,
        view_time: parseFloat(durationSeconds.toFixed(2))
    };
    fetch('http://10.20.233.161:5000/record_view_time', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify(timeData),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) throw new Error('同步停留时间失败');
            return response.json();
        })
        .catch(error => {
            console.error('停留时间同步失败:', error);
            pendingSyncCounts.push({...timeData, is_time: true });
            localStorage.setItem('pendingDishViews', JSON.stringify(pendingSyncCounts));
        });

    currentViewStartTime = null;
    currentViewDishName = null;
    updateRecommendationsUI([dishTag]);
}

// 发送查看次数到后端
function sendViewCountToBackend(data) {
    return fetch('http://10.20.233.161:5000/record_view_count', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify(data),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) throw new Error(`HTTP错误: ${response.status}`);
            return response.json();
        })
        .then(result => {
            console.log('查看次数同步成功:', result);
            return result;
        });
}

// 批量同步统计数据
function syncPendingCounts() {
    if (pendingSyncCounts.length === 0) {
        return Promise.resolve();
    }

    const processedViews = pendingSyncCounts.map(view => ({
        ...view,
        view_time: view.view_time ? parseFloat(view.view_time) : 0
    }));

    return fetch('http://10.20.233.161:5000/batch_record_views', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Username': currentUsername || 'guest'
        },
        body: JSON.stringify({ views: processedViews }),
        credentials: 'include',
        mode: 'cors'
    })
        .then(response => {
            if (!response.ok) throw new Error(`批量同步失败: ${response.status}`);
            return response.json();
        })
        .then(result => {
            console.log('批量同步成功:', result);
            pendingSyncCounts = [];
            localStorage.removeItem('pendingDishViews');
            return result;
        })
        .catch(error => {
            console.error('批量同步失败:', error);
            throw error;
        });
}

function showDishDetail(dishName, dishTag) {
    let dish = data[dishTag]? data[dishTag].find(item => item.name === dishName) : null;
    if (!dish) {
        Object.values(data).some(category => {
            const found = category.find(item => item.name === dishName);
            if (found) {
                dish = found;
                return true;
            }
            return false;
        });
    }

    if (!dish) {
        const similarDish = similarUserRecommendations.find(d => d.dish_name === dishName);
        if (similarDish) {
            dish = {
                name: similarDish.dish_name,
                img: similarDish.img || `https://picsum.photos/400/300?food=${similarDish.dish_name}`,
                desc: similarDish.desc || `相似用户热门推荐菜品，累计点击${similarDish.total_click || 0}次`,
                score: similarDish.score || 4.5,
                time: similarDish.time || '30分钟',
                ingredients: similarDish.ingredients || ['优质食材'],
                isSimilarRecommend: !similarTagsRemoved && similarDish.isSimilarRecommend
            };
        }
    }

    if (!dish) return;

    startImageView(dishName);

    const viewCount = detailViewCounts[dishName] || 0;
    const totalViewTime = imageViewTimes[dishName] || 0;
    const formattedTime = formatDuration(totalViewTime);

    // 修复：替换为新的热门标签逻辑（删除shouldShowHotTag调用）
    const isHot = hotDishes.includes(dishName);
    const showHotTag = isHot && !hotDishClicked[dishName];
    const hotTag = showHotTag ?
        '<span class="hot-tag tag-pill bg-red-500 text-white animate-pulse"><i class="fa fa-fire mr-1"></i> 热门推荐</span>' : '';

    const similarTag = !similarTagsRemoved && dish.isSimilarRecommend?
        '<span class="similar-tag tag-pill bg-blue-500 text-white"><i class="fa fa-users mr-1"></i> 相似用户推荐</span>' : '';

    const modal = document.createElement('div');
    modal.id = 'dish-detail-modal';
    modal.classList.add('fixed', 'inset-0', 'z-50', 'flex', 'items-center', 'justify-center', 'p-4');
    modal.innerHTML = `
        <div id="detail-modal-overlay" class="absolute inset-0 bg-black/50 backdrop-blur-sm"></div>
        <div class="bg-white rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-auto relative z-10">
            <button class="close-detail-btn absolute top-4 right-4 text-gray-500 hover:text-gray-700 transition-colors p-2">
                <i class="fa fa-times text-xl"></i>
            </button>
            <div class="p-6">
                <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div class="md:col-span-1">
                        <img src="${dish.img}" alt="${dish.name}" class="w-full h-auto rounded-lg shadow-md"
                             onerror="this.src='https://picsum.photos/400/300?grayscale'">
                        <div class="mt-4 flex flex-wrap gap-2">
                            ${similarTag}
                            ${hotTag}
                            <span class="tag-pill tag-pill-primary">${dishTag || dish.tag || '未知菜系'}</span>
                            <span class="tag-pill bg-gray-100 text-gray-700">${dish.time}</span>
                            <span class="tag-pill bg-blue-100 text-blue-700 flex items-center">
                                <i class="fa fa-eye mr-1"></i> 查看 ${viewCount} 次
                            </span>
                            <span class="tag-pill bg-purple-100 text-purple-700 flex items-center">
                                <i class="fa fa-clock-o mr-1"></i> 总时长 ${formattedTime}
                            </span>
                        </div>
                    </div>
                    <div class="md:col-span-2">
                        <h2 class="text-2xl font-bold mb-2">${dish.name}</h2>
                        <div class="flex items-center mb-4">
                            <span class="text-yellow-400 flex items-center mr-3">
                                ${getStarIcons(dish.score)}
                                <span class="ml-1 text-gray-600 text-sm">${dish.score.toFixed(1)}</span>
                            </span>
                        </div>

                        <div class="mb-6">
                            <h3 class="font-semibold text-lg mb-2">菜品介绍</h3>
                            <p class="text-gray-700">${dish.desc}</p>
                        </div>

                        <div class="mb-6">
                            <h3 class="font-semibold text-lg mb-2">主要食材</h3>
                            <div class="flex flex-wrap gap-2">
                                ${dish.ingredients? dish.ingredients.map(ingredient => `
                                    <span class="px-3 py-1 bg-gray-100 rounded-full text-sm">${ingredient}</span>
                                `).join('') : ''}
                            </div>
                        </div>

                        <div class="flex gap-4">
                            <button onclick="toggleLike(event, '${dish.name}')" class="bg-primary hover:bg-primary/90 text-white px-6 py-2 rounded-lg font-medium transition-colors flex-1">
                                ${likedDishes.some(item => item.name === dish.name)?
        '<i class="fa fa-heart mr-2"></i> 取消喜欢' :
        '<i class="fa fa-heart-o mr-2"></i> 加入喜欢'
    }
                            </button>
                            <button class="close-detail-btn bg-gray-100 hover:bg-gray-200 text-gray-700 px-6 py-2 rounded-lg font-medium transition-colors">
                                关闭
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(modal);
    document.body.style.overflow = 'hidden';
}

// 关闭菜品详情
function closeDishDetail() {
    if (currentViewDishName) {
        let dishTag = '';
        Object.entries(data).some(([category, dishes]) => {
            const found = dishes.some(d => d.name === currentViewDishName);
            if (found) {
                dishTag = category;
                return true;
            }
            return false;
        });

        endImageView(currentViewDishName);
        updateRecommendationsUI([dishTag]);
    }

    const modal = document.getElementById('dish-detail-modal');
    if (modal) {
        modal.remove();
        document.body.style.overflow = '';
    }
}

function fetchAllUserDishRanking() {
    return fetchWithTimeout('http://10.20.233.161:5000/get_all_user_dish_ranking', {
        method: 'GET',
        headers: {
            'X-Username': currentUsername || 'guest'
        },
        credentials: 'include'
    })
        .then(response => {
            return response.json().then(json => ({ response, json }));
        })
        .then(({ response, json }) => {
            if (json.status!== 'success') {
                throw new Error(`业务请求失败: ${json.message || '未知错误'}`);
            }
            dishRankingData = calculateRankingScores(json.ranking_data);
            return dishRankingData;
        });
}

function calculateRankingScores(rawData) {
    let dishRankingData = [];
    // 兜底：当无原始数据时，注入默认热门菜品
    if (rawData.length === 0) {
        // 从本地默认菜品中选3个作为兜底热门菜品
        const defaultHotDishes = [
            { dish_name: "麻婆豆腐", total_click: 100, total_view_time: 3600 },
            { dish_name: "白切鸡", total_click: 90, total_view_time: 3000 },
            { dish_name: "番茄炒蛋", total_click: 80, total_view_time: 2400 }
        ];
        rawData = defaultHotDishes;
    }

    // 原有逻辑不变...
    dishRankingData = rawData.map(item => {
        const viewCountScore = (item.total_click || 0) * 0.6;
        const viewTimeScore = (item.total_view_time || 0) / 60 * 0.4;
        const totalScore = Math.min(100, Math.max(0, viewCountScore + viewTimeScore));

        let dishDetail = null;
        let dishTag = '未知菜系';
        Object.entries(data).some(([category, dishes]) => {
            const found = dishes.find(d => d.name === item.dish_name);
            if (found) {
                dishDetail = found;
                dishTag = category;
                return true;
            }
            return false;
        });

        return {
            dish_name: item.dish_name,
            total_click: item.total_click || 0,
            total_view_time: item.total_view_time || 0,
            total_score: totalScore.toFixed(1),
            dish_tag: dishTag,
            img: dishDetail?.img || `https://picsum.photos/400/300?food=${item.dish_name}`,
            desc: dishDetail?.desc || '暂无菜品描述'
        };
    }).sort((a, b) => b.total_score - a.total_score).slice(0, 10);

    // 此时hotDishes必然有3个菜品
    hotDishes = dishRankingData.slice(0, 3).map(item => item.dish_name);
    updateRecommendationsUI();
    return dishRankingData;
}renderDishRanking
function renderDishRanking() {
    const rankingContainer = document.getElementById('dish-ranking-list');
    if (!rankingContainer) return;

    rankingContainer.innerHTML = '';
    dishRankingData.forEach((item, index) => {
        const isTop3 = index < 3;
        const rankClass = isTop3
            ? [`bg-yellow-100 text-yellow-800`, `bg-gray-100 text-gray-800`, `bg-amber-100 text-amber-800`][index]
            : `bg-gray-100 text-gray-700`;

        const card = document.createElement('div');
        card.className = 'flex items-center bg-white rounded-xl overflow-hidden shadow-md mb-4 hover:shadow-lg transition-shadow';
        card.innerHTML = `
            <div class="w-12 h-12 flex items-center justify-center ${rankClass} font-bold text-lg">${index + 1}</div>
            <div class="w-20 h-20">
                <img src="${item.img}"
                     alt="${item.dish_name}" class="w-full h-full object-cover">
            </div>
            <div class="flex-1 p-4">
                <div class="flex justify-between items-start">
                    <h3 class="text-lg font-semibold">${item.dish_name}</h3>
                    <span class="tag-pill ${rankClass}">得分: ${item.total_score}</span>
                </div>
                <div class="flex flex-wrap gap-2 mt-2">
                    <span class="tag-pill tag-pill-primary">${item.dish_tag}</span>
                    <span class="tag-pill bg-blue-100 text-blue-700 flex items-center text-xs">
                        <i class="fa fa-eye mr-1"></i> 系统总点击 ${item.total_click}次
                    </span>
                    <span class="tag-pill bg-purple-100 text-purple-700 flex items-center text-xs">
                        <i class="fa fa-clock-o mr-1"></i> 系统总时长 ${formatDuration(item.total_view_time)}
                    </span>
                </div>
            </div>
            <button class="view-detail-btn bg-primary/10 hover:bg-primary/20 text-primary px-4 py-2 rounded-r-xl text-sm font-medium transition-colors"
                    onclick="recordDetailView('${item.dish_name.replace(/'/g, "\\'")}'); showDishDetail('${item.dish_name.replace(/'/g, "\\'")}', '${item.dish_tag.replace(/'/g, "\\'")}')">
                查看详情
            </button>
        `;
        rankingContainer.appendChild(card);
    });

    renderRankingChart();

    const recommendationList = document.getElementById('recommendation-list');
    if (recommendationList && predictRecommendations.length > 0) {
        const predictDishNames = predictRecommendations.map(item => item.dishName).filter(Boolean);
        const weights = {};
        Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
        updateRecommendations([], weights, recommendationList);

        const allCards = recommendationList.querySelectorAll('.card-hover');
        const predictRandomCards = Array.from(allCards).filter(card => {
            const dishName = card.querySelector('h3')?.textContent || '';
            return predictDishNames.includes(dishName);
        });

        predictRandomCards.reverse().forEach(card => {
            recommendationList.insertBefore(card, recommendationList.firstChild);
        });
    }
}

// 新增：渲染排行榜柱状图
function renderRankingChart() {
    const chartCtx = document.getElementById('ranking-chart').getContext('2d');
    if (window.rankingChart) window.rankingChart.destroy();

    const labels = dishRankingData.map(item => item.dish_name.length > 6
        ? item.dish_name.substring(0, 6) + '...'
        : item.dish_name);
    const scores = dishRankingData.map(item => item.total_score);
    const colors = [
        'rgba(255, 205, 86, 0.7)', 'rgba(156, 163, 175, 0.7)', 'rgba(245, 158, 11, 0.7)',
        'rgba(59, 130, 246, 0.7)', 'rgba(16, 185, 129, 0.7)', 'rgba(239, 68, 68, 0.7)',
        'rgba(139, 92, 246, 0.7)', 'rgba(249, 115, 22, 0.7)', 'rgba(22, 163, 74, 0.7)',
        'rgba(107, 114, 128, 0.7)'
    ];

    window.rankingChart = new Chart(chartCtx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [{
                label: '综合得分',
                data: scores,
                backgroundColor: colors,
                borderColor: colors.map(c => c.replace('0.7', '1')),
                borderWidth: 1,
                borderRadius: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: { beginAtZero: true, max: 100, title: { display: true, text: '综合得分' } },
                x: { title: { display: true, text: '菜品名称' } }
            },
            plugins: {
                legend: { display: false },
                title: { display: true, text: '菜品人气Top10', font: { size: 16 } }
            }
        }
    });
}

function rejectDish(dishName, dishTag) {
    if (!rejectedDishes.includes(dishName)) {
        rejectedDishes.push(dishName);
        localStorage.setItem('rejectedDishes', JSON.stringify(rejectedDishes));
    }

    if (dishTag && baseWeights[dishTag] !== undefined) {
        const newWeight = Math.max(0, baseWeights[dishTag] * 0.9);
        baseWeights[dishTag] = newWeight;
        syncWeightToDB(dishTag, newWeight);
        updateWeights([dishTag]);
    }

    updateRejectedDishesList();
    const weights = {};
    Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
    updateRecommendations([], weights, document.getElementById('recommendation-list'));
    updateRecommendationsAfterReject(dishName, dishTag);
}

function restoreRejectedDish(dishName, dishTag) {
    rejectedDishes = rejectedDishes.filter(item => item !== dishName);
    localStorage.setItem('rejectedDishes', JSON.stringify(rejectedDishes));

    if (dishTag && baseWeights[dishTag] !== undefined) {
        const restoredWeight = Math.min(100, baseWeights[dishTag] / 0.9);
        baseWeights[dishTag] = restoredWeight;
        syncWeightToDB(dishTag, restoredWeight);
        updateWeights([dishTag]);
    }

    updateRejectedDishesList();
    const weights = {};
    Object.keys(data).forEach(tag => weights[tag] = baseWeights[tag]);
    updateRecommendations([], weights, document.getElementById('recommendation-list'));
}
function updateRejectedDishesList() {
    const rejectedList = document.getElementById('rejected-dishes-list');
    if (!rejectedList) return;

    rejectedList.innerHTML = '';

    if (rejectedDishes.length === 0) {
        rejectedList.innerHTML = `
            <div class="text-center py-12">
                <i class="fa fa-thumbs-down text-4xl text-gray-300 mb-4"></i>
                <p class="text-gray-500">暂无已拒绝的菜品</p>
            </div>
        `;
        return;
    }

    rejectedDishes.forEach(dishName => {
        let dishDetail = null;
        let dishTag = '';
        Object.entries(data).some(([category, dishes]) => {
            const found = dishes.find(d => d.name === dishName);
            if (found) {
                dishDetail = found;
                dishTag = category;
                return true;
            }
            return false;
        });

        if (!dishDetail) {
            dishDetail = {
                name: dishName,
                img: `https://picsum.photos/400/300?food=${encodeURIComponent(dishName)}`,
                desc: '已拒绝的菜品',
                score: 0,
                time: '未知',
                fallback_img: 'https://picsum.photos/400/300?grayscale'
            };
        }

        const card = document.createElement('div');
        card.className = 'bg-white rounded-xl overflow-hidden shadow-md mb-8 opacity-70';
        card.innerHTML = `
            <div class="relative h-40 overflow-hidden">
                <img src="${dishDetail.img}" alt="${dishDetail.name}" class="w-full h-full object-cover"
                     onerror="this.src='${dishDetail.fallback_img || 'https://picsum.photos/400/300?grayscale'}';this.onerror=null;">
            </div>
            <div class="p-4">
                <h3 class="text-lg font-semibold mb-1">${dishDetail.name}</h3>
                <p class="text-gray-500 text-sm mb-3 line-clamp-1">${dishDetail.desc}</p>
                <button class="restore-btn bg-green-100 hover:bg-green-200 text-green-700 px-3 py-1 rounded-lg text-sm font-medium transition-colors"
                        onclick="restoreRejectedDish('${dishName.replace(/'/g, "\\'")}', '${dishTag.replace(/'/g, "\\'")}')">
                    <i class="fa fa-undo mr-1"></i> 恢复
                </button>
            </div>
        `;
        rejectedList.appendChild(card);
    });
}
// 显示右键菜单
function showContextMenu(e, dishName, dishTag) {
    const menu = document.getElementById('dislike-menu');
    if (!menu) return;

    // 存储当前菜品信息
    menu.dataset.dishName = dishName;
    menu.dataset.dishTag = dishTag;

    // 定位菜单（防止超出视窗）
    const menuWidth = menu.offsetWidth || 120;
    const menuHeight = menu.offsetHeight || 40;
    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;

    let left = e.clientX;
    let top = e.clientY;

    if (left + menuWidth > windowWidth) {
        left = windowWidth - menuWidth - 10;
    }
    if (top + menuHeight > windowHeight) {
        top = windowHeight - menuHeight - 10;
    }

    menu.style.display = 'block';
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
}

// 隐藏右键菜单
function hideContextMenu() {
    const menu = document.getElementById('dislike-menu');
    if (menu) menu.style.display = 'none';
}
// Tailwind 配置
tailwind.config = {
    theme: {
        extend: {
            colors: {
                primary: '#FF6B35',
                secondary: '#4ECDC4',
                accent: '#FFD166',
                dark: '#2A2D34',
                light: '#F7FFF7'
            },
            fontFamily: {
                inter: ['Inter', 'sans-serif'],
            },
        }
    }
};