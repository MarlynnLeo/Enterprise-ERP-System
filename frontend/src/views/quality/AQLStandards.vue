<template>
  <div class="module-page aql-standards-container">
    <PageHeader title="AQL 抽样标准库" subtitle="维护抽样方案与合格判定标准">
      <template #actions>
        <el-button v-permission="'quality:aql:create'" type="primary" @click="handleAdd">
            <el-icon><Plus /></el-icon>新增标准
          </el-button>
      </template>
    </PageHeader>

    <el-card class="data-card journal-card">


      <!-- Search & Filter -->
      <FinanceQueryCard :model="searchForm" @search="handleSearch" @reset="handleReset">
        <template #basic>
          <el-form-item label="关键词">
            <el-input v-model="searchKeyword" placeholder="搜索标准号/名称" clearable @keyup.enter="handleSearch" />
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="searchStatus" placeholder="状态" clearable>
              <el-option label="生效中" value="active" />
              <el-option label="已停用" value="inactive" />
            </el-select>
          </el-form-item>
        </template>
      </FinanceQueryCard>

      <!-- Table Area -->
      <BusinessTable title="AQL 抽样标准库" :loading="loading" :batch-actions="batchActions" :batch-loading="submitting" :batch-refresh="fetchData"
        v-loading="loading"
        :data="tableData"
        border
        class="w-full mt-md"
      >
        <el-table-column prop="code" label="标准编号" width="150" />
        <el-table-column prop="name" label="标准名称" width="200" show-overflow-tooltip />
        <el-table-column prop="aqlLevel" label="AQL 级别" width="100">
          <template #default="scope">
            <el-tag type="info" effect="plain">{{ scope.row.aqlLevel }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="批量范围" width="180">
          <template #default="scope">
            {{ scope.row.batchMin }} ~ {{ scope.row.batchMax }}
          </template>
        </el-table-column>
        <el-table-column prop="sampleSize" label="抽样数 (n)" width="120" />
        <el-table-column prop="acceptLimit" label="允收数 (Ac)" width="120">
          <template #default="scope">
            <span class="text-success font-weight-700">{{ scope.row.acceptLimit }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="rejectLimit" label="拒收数 (Re)" width="120">
          <template #default="scope">
            <span class="text-danger font-weight-700">{{ scope.row.rejectLimit }}</span>
          </template>
        </el-table-column>

        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="scope.row.status === 'active' ? 'success' : 'danger'">
              {{ scope.row.status === 'active' ? '生效中' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>

        <el-table-column prop="updatedAt" label="最后更新" width="160">
          <template #default="scope">
            {{ formatDate(scope.row.updatedAt) }}
          </template>
        </el-table-column>

        <template #actions="scope">
            <div class="table-actions">
              <el-button size="small" @click="handleEdit(scope.row)" v-permission="'quality:aql:update'">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button v-permission="'quality:aql:delete'" size="small" type="danger" @click="handleDelete(scope.row)">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </div>
          </template>
      </BusinessTable>

      <!-- Pagination -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- Dialog -->
    <AppDialog
      v-model="dialogVisible"
      :title="isEdit ? '编辑 AQL 标准' : '新增 AQL 标准'"
      mode="form"
      width="600px"
      @closed="!dialogVisible && resetForm()"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="120px">
        <el-form-item label="标准编号" prop="code">
          <el-input v-model="form.code" placeholder="如 GB/T 2828" :disabled="isEdit" />
        </el-form-item>
        <el-form-item label="标准名称" prop="name">
          <el-input v-model="form.name" placeholder="标准规范的名称描述" />
        </el-form-item>

        <el-divider>抽样字码基准</el-divider>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="AQL 级别" prop="aqlLevel">
              <el-input-number v-model="form.aqlLevel" :precision="5" :step="0.001" :min="0.00001" :max="999.99999" class="w-full" placeholder="如 0.065、0.65" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="抽样数 (n)" prop="sampleSize">
              <el-input-number v-model="form.sampleSize" :precision="0" :min="1" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="适用批量范围" required>
          <el-col :span="11">
            <el-form-item prop="batchMin">
              <el-input-number v-model="form.batchMin" :precision="0" :min="1" class="w-full" placeholder="最小批量" />
            </el-form-item>
          </el-col>
          <el-col class="text-center" :span="2" style="text-align: center; line-height: 32px;">
            <span class="text-gray-500">-</span>
          </el-col>
          <el-col :span="11">
            <el-form-item prop="batchMax">
              <el-input-number v-model="form.batchMax" :precision="0" :min="form.batchMin" class="w-full" placeholder="最大批量" />
            </el-form-item>
          </el-col>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="允收数 (Ac)" prop="acceptLimit">
              <el-input-number v-model="form.acceptLimit" :precision="0" :min="0" :max="form.sampleSize - 1" class="w-full" @change="form.rejectLimit = Number(form.acceptLimit) + 1" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="拒收数 (Re)" prop="rejectLimit">
              <el-input-number v-model="form.rejectLimit" :precision="0" :min="form.acceptLimit + 1" :max="form.acceptLimit + 1" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="状态" prop="status">
          <el-switch
            v-model="form.status"
            active-value="active"
            inactive-value="inactive"
            active-text="生效"
            inactive-text="停用"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="isEdit ? 'quality:aql:update' : 'quality:aql:create'" type="primary" @click="handleSubmit" :loading="submitting">
            确认
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, onMounted } from 'vue';
import { formatDate } from '@/utils/helpers/dateUtils'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, Edit, Delete } from '@element-plus/icons-vue';
import { qualityApi } from '@/api/quality';
import { parsePaginatedData } from '@/utils/responseParser';
import 'dayjs';
import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue';

// ---- State ----
const loading = ref(false);
const submitting = ref(false);
const tableData = ref([]);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(10));
const searchKeyword = ref('');
const searchStatus = ref('');
const searchForm = computed(() => ({ keyword: searchKeyword.value, status: searchStatus.value }));

const dialogVisible = ref(false);
const isEdit = ref(false);
const formRef = ref(null);

const form = ref({
  id: null,
  code: '',
  name: '',
  aqlLevel: null,
  batchMin: 1,
  batchMax: 100,
  sampleSize: 1,
  acceptLimit: 0,
  rejectLimit: 1,
  status: 'active'
});

const rules = {
  code: [{ required: true, message: '请输入标准编号', trigger: 'blur' }],
  name: [{ required: true, message: '请输入标准名称', trigger: 'blur' }],
  aqlLevel: [{ required: true, message: '请输入 AQL 级别', trigger: 'blur' }],
  batchMin: [{ required: true, message: '请输入最小批量', trigger: 'blur' }],
  batchMax: [{ required: true, message: '请输入最大批量', trigger: 'blur' }],
  sampleSize: [{ required: true, message: '请输入抽样数', trigger: 'blur' }],
  acceptLimit: [{ required: true, message: '请输入允收数', trigger: 'blur' }],
  rejectLimit: [{ required: true, message: '请输入拒收数', trigger: 'blur' }]
};

// ---- Methods ----
const fetchData = async () => {
  loading.value = true;
  try {
    const res = await qualityApi.getAqlStandards({
      page: currentPage.value,
      pageSize: pageSize.value,
      keyword: searchKeyword.value,
      status: searchStatus.value
    });
    const pageData = parsePaginatedData(res, { enableLog: false });
    tableData.value = pageData.list;
    total.value = pageData.total;
  } catch (error) {
    console.error('Failed to fetch AQL standards:', error);
    ElMessage.error('获取列表失败');
  } finally {
    loading.value = false;
  }
};

const handleAdd = () => {
  isEdit.value = false;
  resetForm();
  dialogVisible.value = true;
};

const handleEdit = (row) => {
  isEdit.value = true;
  form.value = { ...row };
  // 转换部分数字以防组件报错
  form.value.aqlLevel = Number(row.aqlLevel);
  dialogVisible.value = true;
};

const handleDelete = (row) => {
  if (submitting.value) return;
  ElMessageBox.confirm(`确定要删除标准 ${row.code} 吗？`, '警告', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning'
  }).then(async () => {
    if (submitting.value) return;
    submitting.value = true;
    try {
      await qualityApi.deleteAqlStandard(row.id);
      ElMessage.success('删除成功');
      fetchData();
    } catch (error) {
      console.error('Delete failed:', error);
      ElMessage.error('删除失败');
    } finally {
      submitting.value = false;
    }
  }).catch(() => {});
};

const handleSubmit = () => {
  if (submitting.value || !formRef.value) return;

  formRef.value.validate(async (valid) => {
    if (!valid || submitting.value) return;

    submitting.value = true;
    try {
      if (isEdit.value) {
        await qualityApi.updateAqlStandard(form.value.id, form.value);
        ElMessage.success('更新成功');
      } else {
        await qualityApi.createAqlStandard(form.value);
        ElMessage.success('创建成功');
      }
      dialogVisible.value = false;
      fetchData();
    } catch (error) {
      console.error('Submit failed:', error);
      ElMessage.error(getApiErrorMessage(error, '操作失败'));
    } finally {
      submitting.value = false;
    }
  });
};

const resetForm = () => {
  form.value = {
    id: null,
    code: '',
    name: '',
    aqlLevel: null,
    batchMin: 1,
    batchMax: 100,
    sampleSize: 1,
    acceptLimit: 0,
    rejectLimit: 1,
    status: 'active'
  };
  if (formRef.value) {
    formRef.value.clearValidate();
  }
};

const handleSizeChange = (val) => {
  currentPage.value = 1;
  pageSize.value = val;
  fetchData();
};

const handleCurrentChange = (val) => {
  currentPage.value = val;
  fetchData();
};

const handleSearch = () => { currentPage.value = 1; fetchData() }
const handleReset = () => { searchKeyword.value = ''; searchStatus.value = ''; currentPage.value = 1; fetchData() }

// ---- Lifecycle ----
onMounted(() => {
  fetchData();
});
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'quality:aql:delete', execute: row => qualityApi.deleteAqlStandard(row.id) }
]
</script>

<style scoped>
.aql-standards-container {
  padding: 20px;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.search-container {
  margin-bottom: 20px;
}
.pagination-container {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}
</style>
